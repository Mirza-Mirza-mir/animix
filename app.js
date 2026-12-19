const projects=[
{id:1,title:"Эпоха последних машин",kind:"series",genre:"Фантастика",status:"ongoing",year:2026,rating:"9.6",likes:980,symbol:"⌁",glow:"#8ebd83",tag:"НОВЫЙ ЭПИЗОД",description:"Мир, в котором машины пережили людей. Старые кланы, забытые тайны и решение, способное изменить судьбу последних роботов.",progress:62},
{id:2,title:"Самый богатый человек Захорума",kind:"series",genre:"Приключения",status:"ongoing",year:2026,rating:"9.4",likes:870,symbol:"♛",glow:"#d6a85e",tag:"НОВИНКА",description:"История простого парня, который мечтает выбраться из бедности. Неожиданные встречи и испытания меняют его жизнь.",progress:34},
{id:3,title:"Песчаный дракон",kind:"series",genre:"Фэнтези",status:"soon",year:2026,rating:"—",likes:0,symbol:"♢",glow:"#d5a66c",tag:"СКОРО",description:"Маленький дракон из песков отправляется навстречу большому миру, полному древней магии.",progress:0}
];
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
const read=(k,f)=>{try{return JSON.parse(localStorage.getItem(k))??f}catch{return f}};
let favorites=read("animix_favorites",[]),history=read("animix_history",[]),activeKind="series",toastTimer;
function save(){localStorage.setItem("animix_favorites",JSON.stringify(favorites));localStorage.setItem("animix_history",JSON.stringify(history))}
function toast(msg){const el=$("#toast");el.textContent=msg;el.classList.add("show");clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove("show"),2200)}
function card(p,withProgress=false){return `<article class="media-card" data-open="${p.id}"><div class="poster" data-symbol="${p.symbol}" style="--glow:${p.glow}"><div class="poster-art"></div><span class="poster-tag">${p.tag}</span><button class="fav-toggle ${favorites.includes(p.id)?"saved":""}" data-fav="${p.id}" aria-label="В избранное">${favorites.includes(p.id)?"♥":"♡"}</button></div><div class="card-info"><div class="card-title-row"><h3 class="card-title">${p.title}</h3></div><div class="card-meta">${p.year} · ${p.kind==="series"?"Мультсериал":"Мультфильм"}</div>${withProgress&&p.progress?`<div class="progress"><span style="width:${p.progress}%"></span></div>`:""}</div></article>`}
function renderInto(id,items,progress=false){const el=$("#"+id);if(!el)return;el.innerHTML=items.length?items.map(p=>card(p,progress)).join():'<div class="empty-state">Здесь пока пусто. Загляни в каталог и добавь что-нибудь интересное.</div>'}
function render(){const published=projects.filter(p=>p.status!=="soon").sort((a,b)=>b.year-a.year);renderInto("newGrid",published);renderInto("soonGrid",projects.filter(p=>p.status==="soon"));renderInto("favoritesGrid",favorites.map(id=>projects.find(p=>p.id===id)).filter(Boolean));renderInto("historyGrid",history.map(id=>projects.find(p=>p.id===id)).filter(Boolean),true);renderCatalog();bindCards()}
function renderCatalog(){const items=projects.filter(p=>p.kind===activeKind);renderInto("catalogGrid",items);bindCards()}
function bindCards(){$$("[data-open]").forEach(el=>el.onclick=e=>{if(e.target.closest("[data-fav]"))return;openDetail(+el.dataset.open)});$$("[data-fav]").forEach(b=>b.onclick=e=>{e.stopPropagation();const id=+b.dataset.fav;favorites=favorites.includes(id)?favorites.filter(x=>x!==id):[...favorites,id];save();render();toast(favorites.includes(id)?"Добавлено в избранное":"Удалено из избранного")})}
function openDetail(id){
 const p=projects.find(x=>x.id===id);if(!p)return;
 $("#projectKind").textContent=p.kind==="series"?"МУЛЬТСЕРИАЛ":"МУЛЬТФИЛЬМ";
 $("#projectTitle").textContent=p.title;
 $("#projectMeta").textContent=p.year+" · "+(p.kind==="series"?"Мультсериал":"Мультфильм");
 $("#projectDescription").textContent=p.description;
 $("#projectCoverSymbol").textContent=p.symbol;
 $("#projectCover").style.setProperty("--project-glow",p.glow);
 $("#projectFavorite").textContent=favorites.includes(id)?"♥ В избранном":"♡ В избранное";
 $("#projectFavorite").onclick=()=>{favorites=favorites.includes(id)?favorites.filter(x=>x!==id):[...favorites,id];save();$("#projectFavorite").textContent=favorites.includes(id)?"♥ В избранном":"♡ В избранное";render();toast(favorites.includes(id)?"Добавлено в избранное":"Удалено из избранного")};
 go("project");
}
function go(page){$$(".page").forEach(p=>p.classList.remove("active"));$("#"+page+"Page")?.classList.add("active");$$("[data-page]").forEach(b=>b.classList.toggle("active",b.dataset.page===page));window.scrollTo({top:0,behavior:"smooth"});if(page==="favorites"||page==="history")render()}
$$("[data-page]").forEach(b=>b.addEventListener("click",()=>go(b.dataset.page)));
$("[data-close]").forEach(b=>b.addEventListener("click",()=>$("#detailModal").classList.remove("open")));

$$("[data-kind]").forEach(b=>b.onclick=()=>{activeKind=b.dataset.kind;$$("[data-kind]").forEach(x=>x.classList.toggle("selected",x===b));renderCatalog()});
$("#searchInput").addEventListener("input",e=>{const q=e.target.value.trim().toLowerCase();if(!q)return;go("catalog");activeKind="series";$("[data-kind]").forEach(x=>x.classList.toggle("selected",x.dataset.kind==="series"));$("#catalogGrid").innerHTML=projects.filter(p=>p.kind===activeKind&&(p.title+" "+p.description).toLowerCase().includes(q)).map(p=>card(p)).join()||'<div class="empty-state">Ничего не найдено. Попробуй другой запрос.</div>';bindCards()});
$("#profileButton").onclick=()=>toast("Регистрация не обязательна — можно смотреть без аккаунта");
$("#commentForm").onsubmit=e=>{e.preventDefault();const v=$("#commentInput").value.trim();if(!v)return;const arr=read("animix_news_comments",[]);arr.push({name:"Гость",text:v});localStorage.setItem("animix_news_comments",JSON.stringify(arr));$("#commentInput").value="";showComments();toast("Комментарий добавлен")};
function showComments(){const arr=read("animix_news_comments",[]);$("#newsComments").innerHTML=arr.length?arr.map(c=>`<div class="comment"><b>${escapeHtml(c.name)}</b>${escapeHtml(c.text)}</div>`).join():'<p class="empty-note">Пока здесь тихо. Стань первым, кто оставит комментарий.</p>'}
function escapeHtml(s){return s.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
$("#suggestForm").onsubmit=e=>{e.preventDefault();const inputs=e.target.querySelectorAll("input,textarea");const arr=read("animix_ideas",[]);arr.push({title:inputs[0].value,body:inputs[1].value,date:new Date().toISOString()});localStorage.setItem("animix_ideas",JSON.stringify(arr));e.target.reset();toast("Идея сохранена в этом браузере. Спасибо!")};
document.addEventListener("keydown",e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="k"){e.preventDefault();$("#searchInput").focus()}if(e.key==="Escape")$("#detailModal").classList.remove("open")});
render();showComments();