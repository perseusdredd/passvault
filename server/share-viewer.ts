/**
 * Self-contained viewer page for one-time share links. No external requests, no framework.
 * Reads token from the path and key from location.hash, fetches the envelope (which burns it),
 * decrypts with WebCrypto, renders via textContent only. Envelope format mirrors
 * src/core/share/crypto.ts: base64url(JSON {v:1, iv, ct}), AES-256-GCM, ct = ciphertext||tag.
 */
export const SHARE_VIEWER_HTML = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Shared item</title>
<style>
body{font-family:system-ui,sans-serif;max-width:560px;margin:2rem auto;padding:0 1rem;background:#fff;color:#111}
@media (prefers-color-scheme:dark){body{background:#111;color:#eee}.f{border-color:#333}}
h1{font-size:1.3rem}.f{border:1px solid #ccc;border-radius:8px;padding:.6rem .8rem;margin:.5rem 0}
.l{font-size:.75rem;opacity:.7}.v{font-family:ui-monospace,monospace;white-space:pre-wrap;word-break:break-all}
#msg{opacity:.8}
</style></head><body>
<h1 id="t">Shared item</h1><p id="msg">Decrypting...</p><div id="out"></div>
<script>
(function(){
var msg=document.getElementById('msg'),out=document.getElementById('out'),t=document.getElementById('t');
function fail(m){msg.textContent=m;}
function unb64u(s){
  if(!/^[A-Za-z0-9_-]*$/.test(s))throw new Error('bad');
  var p=s.replace(/-/g,'+').replace(/_/g,'/');while(p.length%4)p+='=';
  var b=atob(p),a=new Uint8Array(b.length);for(var i=0;i<b.length;i++)a[i]=b.charCodeAt(i);return a;
}
function row(label,value){
  var d=document.createElement('div');d.className='f';
  var l=document.createElement('div');l.className='l';l.textContent=label;
  var v=document.createElement('div');v.className='v';v.textContent=value;
  d.appendChild(l);d.appendChild(v);out.appendChild(d);
}
(async function(){
  try{
    var m=/^\/share\/([^\/]+)\/?$/.exec(location.pathname);
    var key=location.hash.slice(1);
    if(!m||!key){fail('This link is invalid.');return;}
    // the first request destroys the item on the server: a link that lost its end must not use it up
    var raw=unb64u(key);
    if(raw.length!==32){fail('This link is incomplete. Copy the whole link and open it again.');return;}
    var r=await fetch('/v1/shares/'+encodeURIComponent(m[1]),{cache:'no-store',referrerPolicy:'no-referrer'});
    if(r.status===404){fail('This link has been viewed or has expired.');return;}
    if(!r.ok){fail('Could not load this link.');return;}
    var env=JSON.parse(new TextDecoder().decode(unb64u((await r.json()).envelope)));
    if(env.v!==1)throw new Error('v');
    var k=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['decrypt']);
    var pt=await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64u(env.iv)},k,unb64u(env.ct));
    var p=JSON.parse(new TextDecoder().decode(pt));
    try{history.replaceState(null,'',location.pathname);}catch(e){}
    t.textContent=String(p.title||'Shared item');
    msg.textContent='This link is now burned. Copy what you need before closing this page.';
    (p.fields||[]).forEach(function(f){row(String(f.label),String(f.value));});
    if(p.totp)row('One-time code secret',String(p.totp));
    if(p.notes)row('Notes',String(p.notes));
  }catch(e){fail('Could not decrypt this link. The key may be wrong or incomplete.');}
})();
})();
</script></body></html>`;
