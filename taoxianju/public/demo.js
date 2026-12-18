const $ = q => document.querySelector(q);
const table = new URLSearchParams(location.search).get("table") || "";
let tableNo = /^\d{1,4}$/.test(table) ? table : '';
const mobile=matchMedia("(max-width:739px)");
document.querySelectorAll(".status").forEach(node=>node.append($("#top").content.cloneNode(true)));
const show = dlg => {if(typeof dlg.showModal==="function")dlg.showModal();else dlg.setAttribute("open","")};
document.querySelectorAll('dialog').forEach(dlg=>{
  dlg.querySelector('.close').onclick=()=>dlg.close();
  dlg.addEventListener('click',e=>{if(e.target===dlg&&e.clientX<dlg.getBoundingClientRect().left)dlg.close()});
});
$("#help").onclick=()=>show($("#info"));
$("#qr").onclick=()=>{
  loadFrame($("#qrFrame"),"/qr.html?embed=1&table="+tableNo);
  show($("#code"));
};
$("#code").addEventListener("close",()=>{
  $("#qrFrame").removeAttribute("srcdoc");
  $("#qrFrame").removeAttribute("src");
});
window.previewTable = number => {
  if (!/^\d{2,4}$/.test(number)) return;
  tableNo = number;
  loadFrame($("#guest"),'/?table='+number);
  $("#code").close();
  if (mobile.matches) select('guest');
  else change('kitchen');
};
let to;
function notify(msg){clearTimeout(to);$("#notice").textContent=msg;$("#notice").hidden=false;to=setTimeout(()=>$("#notice").hidden=true,3200)}
function loadFrame(frame,url){frame.src=url}
let current='kitchen';
function select(page){
  if(page!=='guest')current=page;
  document.body.classList.toggle('shop',page!=='guest');
  for(const b of document.querySelectorAll('[data-page]')){
    const on=b.dataset.page===page;
    b.classList.toggle('sel',on);b.setAttribute('aria-pressed',on);
  }
}
async function change(page) {
  if(page==='guest'){select(page);return}
  let url='/'+page+'?compact=1';
  if(page==='progress'){
    try{
      // Mirror only this demo's guest. A new order from another device must
      // never replace the one the guest is watching.
      const visit=$("#guest").contentWindow.txjVisitSnapshot?.();
      const newest=visit?.orders?.[0];
      if(!newest)return notify('请先在本页点餐，再查看进度');
      url='/?view=order&id='+encodeURIComponent(newest.id)+'&table='+encodeURIComponent(visit.table || tableNo);
    }catch{return notify('订单读取失败，请检查连接')}
  }
  if(current!==page||page==='progress'||!$("#shop").dataset.loaded){
    loadFrame($("#shop"),url);$("#shop").dataset.loaded="1";
  }
  select(page);
}
document.querySelectorAll('[data-page]').forEach(b=>b.onclick=()=>change(b.dataset.page));
mobile.addEventListener('change',()=>select(mobile.matches?'guest':current));
async function start(){
  try{
    const {demo,loggedIn}=await (await fetch('/api/info')).json();
    if(!tableNo) tableNo=(await (await fetch('/api/table-default')).json()).number || '';
    if(demo&&!loggedIn)await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({demo:true})});
  }catch{notify('暂时无法连接点单服务')}
  loadFrame($("#guest"),tableNo ? '/?table='+tableNo : '/');
  await change('kitchen');
  if(mobile.matches)select('guest');
}
start();
