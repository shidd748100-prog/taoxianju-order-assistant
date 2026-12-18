const $=q=>document.querySelector(q);
$('form').addEventListener('submit', event => event.preventDefault());
const params=new URLSearchParams(location.search);
if(params.has('embed'))document.body.classList.add('embed');
if(/^\d{1,3}$/.test(params.get('table')))$('#table').value=params.get('table');
function reset(message){
  $('#msg').textContent=message;$('#matrix').hidden=true;
  $('#url').textContent='';$('#url').removeAttribute('href');
  $('#download').disabled=$('#printBtn').disabled=true;
}
function update(){
  const table=$('#table').value.trim(), origin=$('#ip').value;
  $('#number').textContent=table||'—';
  if(!/^\d{1,3}$/.test(table)||+table===0)return reset('桌号请输入 1 到 999 之间的数字');
  if(!origin)return reset('暂未获取到可扫码地址。请在开店电脑上连接无线网络，用演示页生成桌码。');
  const link=origin+'/?table='+table;
  const code=new TableQR(-1,0);code.addData(link);code.make();
  const n=code.getModuleCount(), s=12;
  const canvas=$('#matrix');canvas.width=canvas.height=s*(n+8);
  const c=canvas.getContext('2d');c.fillStyle='#fff';c.fillRect(0,0,canvas.width,canvas.height);
  c.fillStyle='#000';
  for(let x=0;x<n;x++)for(let y=0;y<n;y++)if(code.isDark(y,x))c.fillRect((x+4)*s,(y+4)*s,s,s);
  canvas.hidden=false;
  $('#url').href=$('#url').textContent=link;
  $('#msg').textContent='微信扫一扫，选好后到店付款';
  $('#printBtn').disabled=$('#download').disabled=false;
}
$('#table').oninput=$('#ip').onchange=update;
$('#printBtn').onclick=()=>window.print();
$('#download').onclick=()=>{
 const out=document.createElement('canvas');out.width=760;out.height=990;
 const c=out.getContext('2d');c.fillStyle='#fff';c.fillRect(0,0,760,990);c.fillStyle='#000';c.textAlign='center';
 c.font='bold 40px "Microsoft YaHei",sans-serif';c.fillText('陶仙居鱼籽炸酱面',380,84);
 c.font='bold 55px "Microsoft YaHei",sans-serif';c.fillText($('#number').textContent+' 号桌',380,176);
 const qr=$('#matrix'),size=(qr.width/12)*Math.floor(680*12/qr.width);
 c.imageSmoothingEnabled=false;c.drawImage(qr,(760-size)/2,540-size/2,size,size);
 c.font='34px "Microsoft YaHei",sans-serif';c.fillText('微信扫一扫，选好后到店付款',380,927);
 const a=document.createElement('a');a.download='陶仙居-'+$('#number').textContent+'号桌.png';a.href=out.toDataURL();a.click();
};
fetch('/api/info').then(r=>r.json()).then(({url,urls})=>{
 const bases=[...new Set([url,...(urls||[])].filter(Boolean))];
 if(!bases.length&&!['localhost','127.0.0.1','[::1]'].includes(location.hostname)&&/^https?:$/.test(location.protocol))bases.push(location.origin);
 for(const base of bases)$('#ip').append(new Option(new URL(base).host,base));
 $('#net').hidden=bases.length<=1;update()
}).catch(()=>reset('无法获取门店地址，请检查服务后刷新。'));
