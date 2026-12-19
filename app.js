let projects=[{id:2,slug:"samyy-bogatyy-chelovek-zahoruma",title:"Самый богатый человек Захорума",kind:"series",year:2026,symbol:"♛",glow:"#d6a85e",tag:"НОВИНКА",description:"История простого парня, который мечтает выбраться из бедности. Неожиданные встречи и испытания меняют его жизнь.",progress:0,cover_url:"",age_rating:"0+",status:"ongoing",genres:["Приключения"]}];
const SUPABASE_URL="https://ibujqngydrjbverrdnzz.supabase.co";
const SUPABASE_KEY="sb_publishable_GbigO3xUt-Nt2CvckzhUXQ_orpjh4kS";
const db=window.supabase?.createClient(SUPABASE_URL,SUPABASE_KEY)||null;
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
const read=(k,f)=>{try{return JSON.parse(localStorage.getItem(k))??f}catch{return f}};
let favorites=read("animix_favorites",[]),history=read("animix_history",[]),activeKind="series",toastTimer;
let engagementCounts=Object.create(null),currentDetailProjectId=null,likedShowIds=read("animix_liked_shows",[]);
let viewerIdCache=null,activeViewSessionId=null,activeViewStartedAt=0,activeViewHeartbeatCount=0;
let activeVideoEpisodeId=null,videoHeartbeatTimer=null,videoSessionStarting=false,lastTrackedVideoTime=0,viewCountCompleted=false;
const UUID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function getViewerId(){
 if(viewerIdCache)return viewerIdCache;
 try{
  const saved=localStorage.getItem("animix_viewer_id");
  if(saved&&UUID_RE.test(saved)){viewerIdCache=saved;return saved}
 }catch(e){}
 let id;
 if(globalThis.crypto?.randomUUID)id=crypto.randomUUID();
 else{const bytes=new Uint8Array(16);crypto.getRandomValues(bytes);bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;id=[...bytes].map((b,i)=>([4,6,8,10].includes(i)? "-":"")+b.toString(16).padStart(2,"0")).join("")}
 viewerIdCache=id;
 try{localStorage.setItem("animix_viewer_id",id)}catch(e){}
 return id;
}
function hasLikedShow(id){return likedShowIds.includes(String(id))}
function save(){localStorage.setItem("animix_favorites",JSON.stringify(favorites));localStorage.setItem("animix_history",JSON.stringify(history))}
function toast(msg){const el=$("#toast");el.textContent=msg;el.classList.add("show");clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove("show"),2200)}
function card(p,withProgress=false){
 const cover=p.cover_url?'<img class="poster-image" src="'+escapeHtml(p.cover_url)+'" alt="">':"";
 const engagement=engagementCounts[String(p.id)]||{likes:0,views:0};
 const canLike=UUID_RE.test(String(p.id));
 const likeMarkup=canLike?`<div class="card-engagement"><button type="button" class="like-action ${hasLikedShow(p.id)?"liked":""}" data-like-show="${p.id}" aria-pressed="${hasLikedShow(p.id)}">${hasLikedShow(p.id)?"♥":"♡"} Нравится</button><span>♥ ${engagement.likes||0}</span><span>▶ ${engagement.views||0}</span></div>`:"";
 return `<article class="media-card" data-open="${p.id}"><div class="poster ${p.cover_url?"has-cover":""}" data-symbol="${p.symbol||"A"}" style="--glow:${p.glow||"#d6a85e"}">${cover}<div class="poster-art"></div><span class="poster-tag">${p.tag||"ANIMIX"}</span><button class="fav-toggle ${favorites.includes(p.id)?"saved":""}" data-fav="${p.id}" aria-label="В избранное">${favorites.includes(p.id)?"♥":"♡"}</button></div><div class="card-info"><div class="card-title-row"><h3 class="card-title">${escapeHtml(p.title)}</h3></div><div class="card-meta">${p.year} · ${p.kind==="series"?"Мультсериал":"Мультфильм"}</div>${likeMarkup}${withProgress&&p.progress?`<div class="progress"><span style="width:${p.progress}%"></span></div>`:""}</div></article>`
}
function renderInto(id,items,progress=false){const el=$("#"+id);if(!el)return;el.innerHTML=items.length?items.map(p=>card(p,progress)).join(""):'<div class="empty-state">Пока здесь нет опубликованных проектов.</div>'}
function render(){const published=projects.filter(p=>p.status!=="soon").sort((a,b)=>b.year-a.year);renderInto("newGrid",published);renderInto("soonGrid",projects.filter(p=>p.status==="soon"));renderInto("favoritesGrid",favorites.map(id=>projects.find(p=>p.id===id)).filter(Boolean));renderInto("historyGrid",history.map(id=>projects.find(p=>p.id===id)).filter(Boolean),true);renderCatalog();bindCards()}
function renderCatalog(){const q=$("#searchInput").value.trim().toLowerCase();const items=projects.filter(p=>p.kind===activeKind&&(!q||(p.title+" "+p.description).toLowerCase().includes(q)));renderInto("catalogGrid",items);bindCards()}
function bindCards(){$("[data-fav]").forEach(b=>{if(b.dataset.bound==="1")return;b.dataset.bound="1";b.onclick=e=>{e.stopPropagation();const id=+b.dataset.fav;favorites=favorites.includes(id)?favorites.filter(x=>x!==id):[...favorites,id];save();render();toast(favorites.includes(id)?"Добавлено в избранное":"Удалено из избранного")}})}
document.addEventListener("click",async e=>{
 const like=e.target.closest("[data-like-show]");
 if(like){e.preventDefault();e.stopPropagation();await likeShow(like.dataset.likeShow);return}
 const watch=e.target.closest("[data-watch-episode]");
 if(watch){e.preventDefault();e.stopPropagation();openEpisodePlayer(watch.dataset.videoUrl,watch.dataset.title,watch.dataset.watchEpisode);return}
 const card=e.target.closest("[data-open]");
 if(!card||e.target.closest("[data-fav]")||e.target.closest("[data-like-show]")||e.target.closest("[data-watch-episode]"))return;
 openDetail(card.dataset.open)
});
function openDetail(id){
 const p=projects.find(x=>String(x.id)===String(id));if(!p)return;
 $("#projectKind").textContent=p.kind==="series"?"МУЛЬТСЕРИАЛ":"КОРОТКОМЕТРАЖКА";
 $("#projectTitle").textContent=p.title;
 $("#projectMeta").textContent=p.year+" · "+(p.kind==="series"?"Мультсериал":"Короткометражка")+(p.age_rating?" · "+p.age_rating:"");
 $("#projectDescription").textContent=p.description||"";
 $("#projectCoverSymbol").textContent=p.symbol||"";
 const cover=$("#projectCover");let image=cover.querySelector(".project-cover-image");
 if(p.cover_url){if(!image){image=document.createElement("img");image.className="project-cover-image";image.alt="Обложка "+p.title;cover.prepend(image)}image.src=p.cover_url;image.classList.remove("hidden")}
 else if(image) image.remove();
 $("#projectFavorite").textContent=favorites.includes(p.id)?"♥ В избранном":"♡ В избранное";
 $("#projectFavorite").onclick=()=>{favorites=favorites.includes(p.id)?favorites.filter(x=>x!==p.id):[...favorites,p.id];save();$("#projectFavorite").textContent=favorites.includes(p.id)?"♥ В избранном":"♡ В избранное";render();toast(favorites.includes(p.id)?"Добавлено в избранное":"Удалено из избранного")};
 go("project");loadProjectEpisodes(p.id);
}
async function loadProjectEpisodes(showId){
 const root=$("#projectEpisodeList"),count=$("#episodeCount");if(!root)return;
 if(!db){root.innerHTML='<p class="empty-note">Список серий временно недоступен.</p>';return}
 root.innerHTML='<p class="empty-note">Загружаем серии…</p>';
 const {data,error}=await db.from("seasons").select("id,season_number,title,episodes(id,episode_number,title,description,video_url,duration_seconds,is_published,published_at)").eq("show_id",showId).order("season_number");
 if(error){root.innerHTML='<p class="empty-note">Не удалось загрузить серии.</p>';if(count)count.textContent="";return}
 const ordered=(data||[]).map(s=>({...s,episodes:(s.episodes||[]).filter(ep=>ep.is_published).sort((a,b)=>a.episode_number-b.episode_number)})).filter(s=>s.episodes.length);
 const total=ordered.reduce((n,s)=>n+s.episodes.length,0);if(count)count.textContent=total+" "+(total===1?"серия":total<5?"серии":"серий");
 if(!total){root.innerHTML='<p class="empty-note">Опубликованных серий пока нет.</p>';return}
 root.innerHTML=ordered.map(s=>'<section class="episode-season"><h3>'+escapeHtml(s.title||("Сезон "+s.season_number))+'</h3>'+s.episodes.map(ep=>'<article class="episode-item"><span class="episode-number">'+String(ep.episode_number).padStart(2,"0")+'</span><div class="episode-info"><strong>'+escapeHtml(ep.title)+'</strong><small>'+escapeHtml(ep.description||"")+(ep.duration_seconds?" · "+Math.floor(ep.duration_seconds/60)+":"+String(ep.duration_seconds%60).padStart(2,"0"):"")+'</small></div>'+(ep.video_url?'<a class="episode-watch" href="'+escapeHtml(ep.video_url)+'" target="_blank" rel="noopener">Смотреть ↗</a>':'<span class="episode-state">Видео не подключено</span>')+'</article>').join("")+'</section>').join("");
}
function go(page){const target=$("#"+page+"Page");if(!target)return;document.querySelectorAll(".page").forEach(p=>p.classList.remove("active"));target.classList.add("active");document.querySelectorAll("[data-page]").forEach(b=>b.classList.toggle("active",b.dataset.page===page));window.scrollTo({top:0,behavior:"smooth"});if(page==="favorites"||page==="history")render();if(page==="catalog")renderCatalog()}
$$("[data-page]").forEach(b=>b.addEventListener("click",()=>go(b.dataset.page)));
$("[data-close]").forEach(b=>b.addEventListener("click",()=>$("#detailModal").classList.remove("open")));

$$("[data-kind]").forEach(b=>b.onclick=()=>{activeKind=b.dataset.kind;$$("[data-kind]").forEach(x=>x.classList.toggle("selected",x===b));renderCatalog()});
$("#searchInput").addEventListener("input",e=>{if(e.target.value.trim())go("catalog");renderCatalog()});
$("#profileButton").onclick=()=>toast("Регистрация не обязательна — можно смотреть без аккаунта");
$("#commentForm").onsubmit=e=>{e.preventDefault();const v=$("#commentInput").value.trim();if(!v)return;const arr=read("animix_news_comments",[]);arr.push({name:"Гость",text:v});localStorage.setItem("animix_news_comments",JSON.stringify(arr));$("#commentInput").value="";showComments();toast("Комментарий добавлен")};
function showComments(){const arr=read("animix_news_comments",[]);$("#newsComments").innerHTML=arr.length?arr.map(c=>`<div class="comment"><b>${escapeHtml(c.name)}</b>${escapeHtml(c.text)}</div>`).join():'<p class="empty-note">Пока здесь тихо. Стань первым, кто оставит комментарий.</p>'}
function escapeHtml(s){return s.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
$("#suggestForm").onsubmit=e=>{e.preventDefault();const inputs=e.target.querySelectorAll("input,textarea");const arr=read("animix_ideas",[]);arr.push({title:inputs[0].value,body:inputs[1].value,date:new Date().toISOString()});localStorage.setItem("animix_ideas",JSON.stringify(arr));e.target.reset();toast("Идея сохранена в этом браузере. Спасибо!")};
document.addEventListener("keydown",e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="k"){e.preventDefault();$("#searchInput").focus()}if(e.key==="Escape")$("#detailModal").classList.remove("open")});
async function loadProjectsFromDatabase(){
 if(!db)return;
 const {data,error}=await db.from("shows").select("*").eq("is_published",true).order("published_at",{ascending:false,nullsFirst:false});
 if(error){console.warn("ANIMIX database unavailable:",error.message);return}
 const previousFavorites=favorites.slice(),previousHistory=history.slice();
 if(!data||data.length===0)return;projects=(data||[]).map(s=>({id:s.id,slug:s.slug,title:s.title,kind:s.content_type==="series"?"series":"film",year:new Date(s.published_at||s.created_at||Date.now()).getFullYear(),rating:"",likes:0,symbol:"♛",glow:"#d6a85e",tag:s.status==="upcoming"?"СКОРО":"ANIMIX",description:s.description||"",progress:0,cover_url:s.cover_url||"",age_rating:s.age_rating,status:s.status==="upcoming"?"soon":s.status,genres:s.genres||[]}));
 const zahorum=projects.find(p=>p.slug==="samyy-bogatyy-chelovek-zahoruma");
 if(zahorum){favorites=previousFavorites.map(x=>x===2?zahorum.id:x);history=previousHistory.map(x=>x===2?zahorum.id:x);save()}
 render();
}
render();showComments();loadProjectsFromDatabase();