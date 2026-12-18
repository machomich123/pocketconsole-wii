import WebKit
#if os(iOS)
import UIKit
class App: UIResponder, UIApplicationDelegate {
 var window: UIWindow?
 func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
  let w = UIWindow(frame: UIScreen.main.bounds)
  let vc = UIViewController()
  let web = WKWebView(frame: w.bounds)
  vc.view = web
  w.rootViewController = vc
  window = w
  w.makeKeyAndVisible()
  web.load(URLRequest(url: URL(string: CommandLine.arguments[1])!))
  return true
 }
}
UIApplicationMain(CommandLine.argc,CommandLine.unsafeArgv,nil,NSStringFromClass(App.self))
#else
import AppKit
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let window = NSWindow(contentRect:NSRect(x:0,y:0,width:480,height:480),styleMask:[.titled],backing:.buffered,defer:false)
let web = WKWebView(frame: window.contentView!.bounds)
window.contentView = web
window.makeKeyAndOrderFront(nil)
web.load(URLRequest(url: URL(string: CommandLine.arguments[1])!))
app.run()
#endif
