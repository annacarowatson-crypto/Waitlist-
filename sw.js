const C="waitlist-v3";
const SHELL=["./","index.html","manifest.webmanifest","cover.jpg","icons/icon-192.png","icons/icon-512.png"];
self.addEventListener("install",e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(SHELL)));self.skipWaiting()});
self.addEventListener("activate",e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==C).map(k=>caches.delete(k)))));self.clients.claim()});
self.addEventListener("fetch",e=>{const u=new URL(e.request.url);
  if(e.request.method!=="GET"||u.origin!==location.origin)return;
  e.respondWith(fetch(e.request).then(r=>{const cp=r.clone();caches.open(C).then(c=>c.put(e.request,cp));return r}).catch(()=>caches.match(e.request).then(r=>r||caches.match("index.html"))))});
self.addEventListener("push",e=>{let d={};try{d=e.data.json()}catch(err){d={title:"Wait List",body:e.data?e.data.text():""}}
  e.waitUntil(self.registration.showNotification(d.title||"Wait List",{body:d.body||"",icon:"icons/icon-192.png",badge:"icons/icon-192.png",data:{url:d.url||"./#alerts"}}))});
self.addEventListener("notificationclick",e=>{e.notification.close();const url=e.notification.data&&e.notification.data.url||"./";
  e.waitUntil(self.clients.matchAll({type:"window"}).then(ws=>{for(const w of ws){if("focus" in w){w.navigate(url);return w.focus()}}return self.clients.openWindow(url)}))});
