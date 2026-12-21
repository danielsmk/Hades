package io.github.danielsmk.hades;

import java.net.IDN;
import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.URI;
import java.util.Locale;

/** Fail-closed request gate. DNS preflight is not socket pinning or rebinding protection. */
public final class BrowserPolicy {
    public interface Resolver { InetAddress[] resolve(String host) throws Exception; }
    public static final Resolver SYSTEM_RESOLVER = new Resolver() {
        @Override public InetAddress[] resolve(String host) throws Exception { return InetAddress.getAllByName(host); }
    };
    public static final class Decision {
        public final boolean allowed; public final String reason; public final URI uri; public final String method;
        private Decision(boolean ok, String why, URI u, String m) { allowed=ok; reason=why; uri=u; method=m; }
    }
    private BrowserPolicy() {}
    public static Decision check(String rawUrl, String method, Resolver resolver) {
        URI u;
        try { if (rawUrl == null || rawUrl.length() > 8192) return no("missing/oversized URL"); u=new URI(rawUrl); }
        catch (Exception e) { return no("malformed URL"); }
        String m=method == null ? "" : method.trim().toUpperCase(Locale.ROOT);
        if (!m.equals("GET") && !m.equals("HEAD")) return no("method not allowed");
        if (!"https".equalsIgnoreCase(u.getScheme()) || u.isOpaque()) return no("HTTPS required");
        if (u.getRawUserInfo()!=null || u.getHost()==null) return no("userinfo or invalid host");
        if (u.getPort()!=-1 && u.getPort()!=443) return no("non-default port");
        String h=u.getHost().toLowerCase(Locale.ROOT);
        if (h.startsWith("[") || isIpLiteral(h)) return no("IP literal forbidden");
        String ascii;
        try { ascii=IDN.toASCII(h, IDN_STD3); } catch (Exception e) { return no("invalid hostname"); }
        ascii=ascii.toLowerCase(Locale.ROOT);
        if (!validPublicHostname(ascii)) return no("local, reserved, or invalid hostname");
        if (resolver==null) return no("DNS resolver unavailable");
        try {
            InetAddress[] answers=resolver.resolve(ascii);
            if (answers==null || answers.length==0) return no("empty DNS answer");
            for (InetAddress a:answers) if (a==null || !isPublicAddress(a)) return no("non-public DNS answer");
        } catch (Exception e) { return no("DNS failure"); }
        return new Decision(true,"allowed",u,m);
    }
    // Java 8 source does not include IDN flags as a named public constant.
    private static final int IDN_STD3 = 2;
    private static Decision no(String why) { return new Decision(false,why,null,null); }
    private static boolean isIpLiteral(String h) {
        if (h.indexOf(':')>=0) return true;
        if (h.matches("[0-9.]+")) return true;
        // Reject alternative numeric IPv4 syntaxes (hex/octal/integer) as literals too.
        return h.matches("(?i)(0x[0-9a-f]+|[0-9]+)(\\.(0x[0-9a-f]+|[0-9]+))*");
    }
    private static boolean validPublicHostname(String h) {
        if (h.length()>253 || h.indexOf('.')<1 || h.endsWith(".")) return false;
        String[] labels=h.split("\\.",-1);
        for(String l:labels) if(l.isEmpty() || l.length()>63 || l.startsWith("-") || l.endsWith("-")) return false;
        String t=labels[labels.length-1];
        if (t.length()<2 || t.matches("[0-9]+")) return false;
        if (h.equals("localhost") || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".intranet") || h.endsWith(".home") || h.endsWith(".lan") || h.endsWith(".test") || h.endsWith(".invalid") || h.endsWith(".example") || h.endsWith(".onion") || h.endsWith(".arpa")) return false;
        return true;
    }
    public static boolean isPublicAddress(InetAddress a) {
        byte[] b=a.getAddress();
        if (a instanceof Inet4Address) {
            int x=b[0]&255,y=b[1]&255,z=b[2]&255;
            if (x==0 || x==10 || x==127 || x>=224 || (x==100&&y>=64&&y<=127) || (x==169&&y==254) || (x==172&&y>=16&&y<=31) || (x==192&&y==168) || (x==192&&y==0) || (x==192&&y==2) || (x==192&&y==88&&z==99) || (x==198&&(y==18||y==19)) || (x==198&&y==51&&z==100) || (x==203&&y==0&&z==113)) return false;
            return true;
        }
        if (!(a instanceof Inet6Address) || b.length!=16) return false;
        // Only global-unicast 2000::/3, excluding IETF special-purpose/documentation/transition blocks.
        int first=b[0]&255, second=b[1]&255;
        if ((first&0xe0)!=0x20) return false;
        if (first==0x20 && second==0x01 && ((b[2]&255)==0x0d && (b[3]&255)==0xb8 || (b[2]&255)==0x00 && ((b[3]&255)==0x00 || (b[3]&255)==0x02) || (b[2]&255)==0x00 && (b[3]&255)==0x10)) return false;
        if (first==0x20 && second==0x02) return false; // 6to4
        if (first==0x3f && second==0xff) return false; // documentation 3fff::/20
        return true;
    }
}
