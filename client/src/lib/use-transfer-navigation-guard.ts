import { useEffect } from "react";

// Guard SPA history changes as well as full reloads. File/passphrase drafts stay
// in memory only; never persist them into localStorage to survive navigation.
export function useTransferNavigationGuard(dirty:boolean,busy:boolean,message:string) {
  useEffect(()=>{
    if(!dirty) return;
    const allowed=()=>!busy&&window.confirm(message);
    const unload=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue="";};
    window.addEventListener("beforeunload",unload);
    const navigation=(window as Window & {navigation?:EventTarget}).navigation;
    const navigate=(event:Event)=>{
      const destination=(event as Event & {destination?:{url:string;sameDocument:boolean}}).destination;
      if(destination?.sameDocument&&destination.url!==window.location.href&&event.cancelable&&!allowed()) event.preventDefault();
    };
    // Navigation API covers pushState, back and forward before the route unmounts.
    // Older browsers still get a capture-phase warning for app navigation links.
    const link=(event:MouseEvent)=>{
      const anchor=(event.target as Element)?.closest?.("a[href]") as HTMLAnchorElement|null;
      if(!anchor||anchor.download||anchor.target==="_blank"||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey||event.button!==0) return;
      if(anchor.origin===window.location.origin&&anchor.pathname===window.location.pathname&&anchor.search===window.location.search) return;
      if(!allowed()){event.preventDefault();event.stopImmediatePropagation();}
    };
    if(navigation) navigation.addEventListener("navigate",navigate);
    else document.addEventListener("click",link,true);
    return ()=>{
      window.removeEventListener("beforeunload",unload);
      if(navigation) navigation.removeEventListener("navigate",navigate);
      else document.removeEventListener("click",link,true);
    };
  },[dirty,busy,message]);
}
