package io.github.danielsmk.hades;
import java.net.*;
public final class BrowserPolicyChecks {
 static int n; static void ok(boolean x,String s){n++;if(!x)throw new AssertionError(s);}
 static BrowserPolicy.Resolver answer(final String...ips){return host->{InetAddress[] a=new InetAddress[ips.length];for(int i=0;i<ips.length;i++)a[i]=InetAddress.getByName(ips[i]);return a;};}
 static boolean check(String u,String m,String...ips){return BrowserPolicy.check(u,m,answer(ips)).allowed;}
 public static void main(String[]z)throws Exception{
  ok(check("https://example.com/","GET","93.184.216.34"),"public GET"); ok(check("https://example.com/","HEAD","1.1.1.1"),"HEAD");
  for(String m:new String[]{"POST","PUT","DELETE",""})ok(!check("https://example.com",m,"1.1.1.1"),"deny method "+m);
  for(String u:new String[]{"http://example.com","https://u:p@example.com","https://example.com:444","https://localhost","https://x.local","https://x.test","https://127.0.0.1","https://[2606:4700:4700::1111]","https://bad_host.example.com"})ok(!check(u,"GET","1.1.1.1"),"deny URL "+u);
  ok(!BrowserPolicy.check("https://example.com","GET",h->{throw new Exception();}).allowed,"DNS failure");
  ok(!BrowserPolicy.check("https://example.com","GET",h->new InetAddress[0]).allowed,"empty DNS");
  for(String ip:new String[]{"0.1.2.3","10.0.0.1","100.64.0.1","127.0.0.1","169.254.1.1","172.16.0.1","172.31.255.1","192.168.1.1","192.0.0.1","192.0.2.1","198.18.0.1","198.19.1.1","198.51.100.2","203.0.113.1","224.0.0.1","255.255.255.255"})ok(!check("https://example.com","GET",ip),"deny IPv4 "+ip);
  for(String ip:new String[]{"::","::1","fc00::1","fd12::1","fe80::1","2001:db8::1","2001:2::1","2001:10::1","2002::1","3fff::1"})ok(!check("https://example.com","GET",ip),"deny IPv6 "+ip);
  ok(check("https://example.com","GET","2606:4700:4700::1111"),"public IPv6"); System.out.println("BrowserPolicyChecks: "+n+" checks passed");
 }
}
