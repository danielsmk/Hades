package io.github.danielsmk.hades;
import java.io.*;import java.net.*;import java.util.*;
public final class BrowserHttpsTransportChecks {
 static int n;static void ok(boolean b,String s){n++;if(!b)throw new AssertionError(s);}
 static final class Fake implements BrowserHttpsTransport.Connection{int s;String loc;Fake(int x,String l){s=x;loc=l;}public int status(){return s;}public String header(String h){return "Location".equalsIgnoreCase(h)?loc:"ok";}public Map<String,String> headers(){return Collections.emptyMap();}public InputStream body(){return new ByteArrayInputStream(new byte[]{1});}public void close(){}}
 static final class Fixture implements BrowserHttpsTransport.Connector{int calls;List<String> urls=new ArrayList<>();Map<String,Fake> replies=new HashMap<>();public BrowserHttpsTransport.Connection open(URI u,String m,Map<String,String> h,int t){calls++;urls.add(u.toString());return replies.get(u.getHost());}}
 static BrowserPolicy.Resolver pub=h->{return new InetAddress[]{InetAddress.getByName("1.1.1.1")};};
 static BrowserHttpsTransport make(Fixture f){return new BrowserHttpsTransport(pub,f,100);}
 public static void main(String[]z){
  Fixture f=new Fixture();f.replies.put("a.example.com",new Fake(302,"https://b.example.com/path"));f.replies.put("b.example.com",new Fake(200,null));BrowserHttpsTransport.Response r=make(f).fetch("https://a.example.com","GET",null);ok(!r.blocked&&r.status==200&&f.calls==2,"public redirect fetched manually");
  f=new Fixture();f.replies.put("a.example.com",new Fake(302,"http://b.example.com/"));r=make(f).fetch("https://a.example.com","GET",null);ok(r.blocked&&r.status==403&&f.calls==1,"HTTP redirect blocks");
  f=new Fixture();f.replies.put("a.example.com",new Fake(302,"https://b.example.com/"));BrowserHttpsTransport t=new BrowserHttpsTransport(h->new InetAddress[]{InetAddress.getByName(h.startsWith("b.")?"10.0.0.1":"1.1.1.1")},f,100);r=t.fetch("https://a.example.com","GET",null);ok(r.blocked&&f.calls==1,"private redirect blocked before fetch");
  f=new Fixture();f.replies.put("a.example.com",new Fake(302,"https://a.example.com/"));r=make(f).fetch("https://a.example.com/","GET",null);ok(r.blocked&&f.calls==1,"cycle blocked");
  f=new Fixture();for(int i=0;i<10;i++){final int k=i; f.replies.put("h"+i+".example.com",new Fake(302,"https://h"+(i+1)+".example.com/"));}f.replies.put("h10.example.com",new Fake(200,null));r=make(f).fetch("https://h0.example.com","GET",null);ok(r.blocked&&f.calls<=BrowserHttpsTransport.MAX_REDIRECTS+1,"overlong chain capped");
  f=new Fixture();r=make(f).fetch("http://a.example.com","GET",null);ok(r.blocked&&f.calls==0,"invalid initial URL no fetch");
  f=new Fixture();r=make(f).fetch("https://a.example.com","POST",null);ok(r.blocked&&f.calls==0,"invalid method no fetch");
  f=new Fixture();r=make(f).fetch("https://a.example.com","GET",null);ok(r.blocked&&r.body!=null,"transport failure explicit response");
  System.out.println("BrowserHttpsTransportChecks: "+n+" checks passed");
 }
}
