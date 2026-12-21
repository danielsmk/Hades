package io.github.danielsmk.hades;

import java.io.ByteArrayInputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import javax.net.ssl.HttpsURLConnection;

/** Single fail-closed HTTPS transport for WebView and ServiceWorker adapters. */
public final class BrowserHttpsTransport {
    public static final int MAX_REDIRECTS=8;
    public interface Connection { int status() throws Exception; String header(String name); Map<String,String> headers(); InputStream body() throws Exception; void close(); }
    public interface Connector { Connection open(URI uri, String method, Map<String,String> headers, int timeoutMs) throws Exception; }
    public static final class Response {
        public final int status; public final String reason; public final Map<String,String> headers; public final InputStream body; public final boolean blocked; public final String finalUrl;
        public Response(int s,String r,Map<String,String> h,InputStream b,boolean x){this(s,r,h,b,x,"");}
        public Response(int s,String r,Map<String,String> h,InputStream b,boolean x,String finalUrl){status=s;reason=r;headers=Collections.unmodifiableMap(new LinkedHashMap<>(h));body=b;blocked=x;this.finalUrl=finalUrl==null?"":finalUrl;}
    }
    private final BrowserPolicy.Resolver resolver; private final Connector connector; private final int timeoutMs;
    public BrowserHttpsTransport(){this(BrowserPolicy.SYSTEM_RESOLVER, new UrlConnector(), 15000);}
    public BrowserHttpsTransport(BrowserPolicy.Resolver r, Connector c, int timeout){resolver=r;connector=c;timeoutMs=Math.max(1,timeout);}
    public Response fetch(String url,String method,Map<String,String> requestHeaders){
        String m=method==null?"":method.toUpperCase(Locale.ROOT); String current=url;
        java.util.Set<String> seen=new java.util.HashSet<>();
        for(int hop=0;hop<=MAX_REDIRECTS;hop++){
            BrowserPolicy.Decision d=BrowserPolicy.check(current,m,resolver);
            if(!d.allowed)return blocked("Blocked: "+d.reason,current);
            String key=d.uri.normalize().toASCIIString(); if(!seen.add(key))return blocked("Blocked: redirect cycle",current);
            Connection c=null;
            try {
                c=connector.open(d.uri,m,safeHeaders(requestHeaders),timeoutMs);
                int status=c.status();
                if(status>=300&&status<400){String location=c.header("Location"); c.close(); c=null;
                    if(location==null||hop==MAX_REDIRECTS)return blocked("Blocked: redirect limit or missing Location",current);
                    URI next=d.uri.resolve(location); current=next.toASCIIString(); continue;
                }
                if(status<100||status>599)return blocked("Blocked: invalid status",current);
                InputStream body=m.equals("HEAD")?new ByteArrayInputStream(new byte[0]):c.body();
                final Connection owner=c;
                InputStream managed=new FilterInputStream(body){
                    private boolean closed;
                    private void release(){if(!closed){closed=true;try{owner.close();}catch(Exception ignored){}}}
                    @Override public int read() throws IOException {try{int value=super.read();if(value<0)release();return value;}catch(IOException failure){release();throw failure;}}
                    @Override public int read(byte[] bytes,int offset,int length)throws IOException{try{int count=super.read(bytes,offset,length);if(count<0)release();return count;}catch(IOException failure){release();throw failure;}}
                    @Override public void close() throws IOException {try{super.close();}finally{release();}}
                };
                Map<String,String> hs=c.headers()==null?Collections.<String,String>emptyMap():c.headers();
                String reason=c.header(":reason"); if(reason==null)reason="";
                Response response=new Response(status,reason,hs,managed,false,current); c=null; return response;
            } catch(Exception e){return blocked("Blocked: transport/TLS failure",current);}
            finally {if(c!=null)try{c.close();}catch(Exception ignored){}}
        }
        return blocked("Blocked: redirect limit",current);
    }
    private static Map<String,String> safeHeaders(Map<String,String> in){
        Map<String,String> out=new LinkedHashMap<>(); if(in==null)return out;
        for(Map.Entry<String,String> e:in.entrySet()){
            String k=e.getKey(),v=e.getValue(); if(k==null||v==null||!k.matches("[A-Za-z0-9-]{1,64}")||v.length()>8192||v.indexOf('\r')>=0||v.indexOf('\n')>=0)continue;
            String low=k.toLowerCase(Locale.ROOT); if(low.equals("host")||low.equals("connection")||low.equals("proxy-connection")||low.equals("content-length")||low.equals("cookie")||low.equals("authorization")||low.startsWith("sec-"))continue;
            out.put(k,v);
        } return out;
    }
    private static Response blocked(String why,String url){Map<String,String> h=new LinkedHashMap<>();h.put("Content-Type","text/plain; charset=utf-8");h.put("Cache-Control","no-store");return new Response(403,why,h,new ByteArrayInputStream(new byte[0]),true,url);}
    private static final class UrlConnector implements Connector {
        public Connection open(URI uri,String method,Map<String,String> headers,int timeout)throws Exception{
            URL url=uri.toURL(); java.net.URLConnection raw=url.openConnection(); if(!(raw instanceof HttpsURLConnection))throw new java.io.IOException("HTTPS required");
            final HttpsURLConnection c=(HttpsURLConnection)raw; c.setInstanceFollowRedirects(false); c.setConnectTimeout(timeout);c.setReadTimeout(timeout);c.setRequestMethod(method);
            for(Map.Entry<String,String> h:headers.entrySet())c.setRequestProperty(h.getKey(),h.getValue());
            return new Connection(){public int status()throws Exception{return c.getResponseCode();}public String header(String n){return c.getHeaderField(n);}public Map<String,String> headers(){return c.getHeaderFields().entrySet().stream().filter(e->e.getKey()!=null&&!e.getValue().isEmpty()).collect(java.util.stream.Collectors.toMap(Map.Entry::getKey,e->e.getValue().get(0),(a,b)->a,LinkedHashMap::new));}public InputStream body()throws Exception{InputStream s=c.getInputStream();return s==null?new ByteArrayInputStream(new byte[0]):s;}public void close(){c.disconnect();}};
        }
    }
}
