let projects=[{id:"40da42d5-65b5-42e5-9c9c-bcbce65b3499",slug:"samyy-bogatyy-chelovek-zahoruma",title:"Самый богатый человек Захорума",kind:"series",year:2026,symbol:"♛",glow:"#d6a85e",tag:"НОВИНКА",description:"История простого парня, который мечтает выбраться из бедности. Неожиданные встречи и испытания меняют его жизнь.",progress:0,cover_url:"https://ibujqngydrjbverrdnzz.supabase.co/storage/v1/object/public/animix-images/covers/samyy-bogatyy-chelovek-zahoruma-1797682177272.png",banner_url:"https://ibujqngydrjbverrdnzz.supabase.co/storage/v1/object/public/animix-images/banners/samyy-bogatyy-chelovek-zahoruma-1797706572664-24lts.png",age_rating:"0+",status:"ongoing",genres:["Приключения"]}];
const SUPABASE_URL="https://ibujqngydrjbverrdnzz.supabase.co";
const SUPABASE_KEY="sb_publishable_GbigO3xUt-Nt2CvckzhUXQ_orpjh4kS";
const db=window.supabase?.createClient(SUPABASE_URL,SUPABASE_KEY)||null;
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
const read=(k,f)=>{try{return JSON.parse(localStorage.getItem(k))??f}catch{return f}};
let favorites=read("animix_favorites",[]),watchHistory=read("animix_history",[]),activeKind="series",toastTimer;
let engagementCounts=Object.assign(Object.create(null),{"40da42d5-65b5-42e5-9c9c-bcbce65b3499":{likes:1,views:0}}),currentDetailProjectId=null,likedShowIds=Array.isArray(read("animix_liked_shows",[]))?read("animix_liked_shows",[]):[];
let pendingLikeIds=new Set();
let viewerIdCache=null,activeViewSessionId=null,activeViewStartedAt=0,activeViewHeartbeatCount=0;
let activeVideoEpisodeId=null,videoHeartbeatTimer=null,videoSessionStarting=false,lastTrackedVideoTime=0,viewCountCompleted=false;
let bunnyPlayerInstance=null,kinescopePlayerInstance=null,kinescopeFactoryPromise=null,activePlayerKind="native",activePlayerPlaying=false,activePlayerCurrentTime=0;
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
function save(){localStorage.setItem("animix_favorites",JSON.stringify(favorites));localStorage.setItem("animix_history",JSON.stringify(watchHistory))}
function toast(msg){const el=$("#toast");el.textContent=msg;el.classList.add("show");clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove("show"),2200)}
function card(p,withProgress=false){
 const cover=p.cover_url?'<img class="poster-image" src="'+escapeHtml(p.cover_url)+'" alt="">':"";
 const engagement=engagementCounts[String(p.id)]||{likes:0,views:0};
 const canLike=UUID_RE.test(String(p.id));
 const likeMarkup=canLike?`<div class="card-engagement"><button type="button" class="like-action ${hasLikedShow(p.id)?"liked":""}" data-like-show="${p.id}" aria-pressed="${hasLikedShow(p.id)}">${hasLikedShow(p.id)?"♥":"♡"} Нравится</button><span data-like-count data-show-likes="${p.id}">♥ ${engagement.likes||0}</span><span>▶ ${engagement.views||0}</span></div>`:"";
 return `<article class="media-card" data-open="${p.id}"><div class="poster ${p.cover_url?"has-cover":""}" data-symbol="${p.symbol||"A"}" style="--glow:${p.glow||"#d6a85e"}">${cover}<div class="poster-art"></div><span class="poster-tag">${p.tag||"ANIMIX"}</span><button class="fav-toggle ${favorites.includes(p.id)?"saved":""}" data-fav="${p.id}" aria-label="В избранное">${favorites.includes(p.id)?"♥":"♡"}</button></div><div class="card-info"><div class="card-title-row"><h3 class="card-title">${escapeHtml(p.title)}</h3></div><div class="card-meta">${p.year} · ${p.kind==="series"?"Мультсериал":"Мультфильм"}</div>${likeMarkup}<button type="button" class="card-open-button">${p.kind==="series"?"Смотреть серии":"Открыть фильм"} <span>→</span></button>${withProgress&&p.progress?`<div class="progress"><span style="width:${p.progress}%"></span></div>`:""}</div></article>`
}
function renderHomeHero(){
 const hero=$("#homeHero"),image=$("#homeHeroImage"),eyebrow=$("#homeHeroEyebrow"),kicker=$("#homeHeroKicker"),title=$("#homeHeroTitle"),description=$("#homeHeroDescription"),primary=$("#homeHeroPrimary"),index=$("#homeHeroIndex");
 if(!hero||!image||!title||!description||!primary)return;
 const featured=projects.find(p=>p.is_home_featured===true&&p.status!=="soon");
 if(!featured){
  hero.classList.remove("has-featured-show");
  image.removeAttribute("src");image.classList.add("hidden");
  if(eyebrow)eyebrow.textContent="ТВОЯ СЛЕДУЮЩАЯ ИСТОРИЯ";
  if(kicker)kicker.textContent="МИРЫ. ИСТОРИИ. ЭМОЦИИ.";
  title.innerHTML="Смотри больше.<br><em>Открывай новое.</em>";
  description.textContent="Авторские мультсериалы и мультфильмы в одном месте.";
  primary.innerHTML='Исследовать каталог <span>↗</span>';
  primary.dataset.page="catalog";primary.onclick=null;
  if(index)index.textContent="01 / 04";
  return;
 }
 const imageUrl=featured.banner_url||featured.cover_url||"";
 if(imageUrl){image.src=imageUrl;image.alt="Главный баннер: "+featured.title;image.classList.remove("hidden")}
 else{image.removeAttribute("src");image.classList.add("hidden")}
 hero.classList.add("has-featured-show");
 if(eyebrow)eyebrow.textContent="ВЫБОР ANIMIX";
 if(kicker)kicker.textContent=featured.kind==="series"?"ГЛАВНЫЙ МУЛЬТСЕРИАЛ":"ГЛАВНЫЙ ФИЛЬМ";
 title.textContent=featured.title;
 description.textContent=featured.description||"Открой эту историю на ANIMIX.";
 primary.innerHTML=(featured.kind==="series"?"Смотреть серии":"Смотреть фильм")+' <span>↗</span>';
 delete primary.dataset.page;
 primary.onclick=()=>openDetail(featured.id);
 if(index)index.textContent="ГЛАВНЫЙ БАННЕР";
}
function renderInto(id,items,progress=false){const el=$("#"+id);if(!el)return;el.innerHTML=items.length?items.map(p=>card(p,progress)).join(""):'<div class="empty-state">Пока здесь нет опубликованных проектов.</div>'}
function render(){const published=projects.filter(p=>p.status!=="soon").sort((a,b)=>b.year-a.year);renderHomeHero();renderInto("newGrid",published);renderInto("soonGrid",projects.filter(p=>p.status==="soon"));renderInto("favoritesGrid",favorites.map(id=>projects.find(p=>p.id===id)).filter(Boolean));renderInto("historyGrid",watchHistory.map(id=>projects.find(p=>p.id===id)).filter(Boolean),true);renderCatalog();bindCards()}
function syncCatalogGenreOptions(){
 const select=$("#genreFilter");if(!select)return;
 const genres=[...new Set(projects.flatMap(p=>p.genres||[]).map(g=>String(g).trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"ru"));
 const signature=JSON.stringify(genres);
 if(select.dataset.signature===signature)return;
 const previous=select.value;
 select.dataset.signature=signature;
 select.innerHTML='<option value="">Все жанры</option>'+genres.map(g=>'<option value="'+escapeHtml(g)+'">'+escapeHtml(g)+'</option>').join("");
 if(genres.includes(previous))select.value=previous;
}
function renderCatalog(){
 syncCatalogGenreOptions();
 const q=$("#searchInput").value.trim().toLowerCase();
 const genre=$("#genreFilter")?.value||"";
 const status=$("#statusFilter")?.value||"";
 const sort=$("#catalogSort")?.value||"newest";
 const items=projects.filter(p=>
  p.kind===activeKind&&
  (!q||(p.title+" "+p.description+" "+(p.genres||[]).join(" ")).toLowerCase().includes(q))&&
  (!genre||(p.genres||[]).includes(genre))&&
  (!status||p.status===status)
 );
 const score=(p,key)=>Number(engagementCounts[String(p.id)]?.[key]||0);
 items.sort((a,b)=>{
  if(sort==="popular")return score(b,"views")-score(a,"views");
  if(sort==="likes")return score(b,"likes")-score(a,"likes");
  if(sort==="title")return a.title.localeCompare(b.title,"ru");
  return Number(b.publishedAt||b.year||0)-Number(a.publishedAt||a.year||0);
 });
 renderInto("catalogGrid",items);bindCards();
}
function bindCards(){$$("[data-fav]").forEach(b=>{if(b.dataset.bound==="1")return;b.dataset.bound="1";b.onclick=e=>{e.stopPropagation();const id=String(b.dataset.fav);favorites=favorites.includes(id)?favorites.filter(x=>x!==id):[...favorites,id];save();render();toast(favorites.includes(id)?"Добавлено в избранное":"Удалено из избранного")}})}
document.addEventListener("click",async e=>{
 const like=e.target.closest("[data-like-show]");
 if(like){e.preventDefault();e.stopPropagation();await likeShow(like.dataset.likeShow);return}
 const watch=e.target.closest("[data-watch-episode]");
 if(watch){e.preventDefault();e.stopPropagation();openEpisodePlayer(watch.dataset.videoUrl,watch.dataset.title,watch.dataset.watchEpisode);return}
 const card=e.target.closest("[data-open]");
 if(!card||e.target.closest("[data-fav]")||e.target.closest("[data-like-show]")||e.target.closest("[data-watch-episode]"))return;
 openDetail(card.dataset.open)
});
function openDetail(id,fromRoute=false){
 const p=projects.find(x=>String(x.id)===String(id));if(!p)return;
 currentDetailProjectId=String(p.id);
 $("#projectKind").textContent=p.kind==="series"?"МУЛЬТСЕРИАЛ":"КОРОТКОМЕТРАЖКА";
 $("#projectTitle").textContent=p.title;
 $("#projectMeta").textContent=p.year+" · "+(p.kind==="series"?"Мультсериал":"Короткометражка")+(p.age_rating?" · "+p.age_rating:"");
 $("#projectDescription").textContent=p.description||"";
 const banner=$("#projectBanner"),bannerImage=$("#projectBannerImage");if(banner&&bannerImage){const bannerUrl=p.banner_url||p.cover_url;if(bannerUrl){bannerImage.src=bannerUrl;bannerImage.alt="Изображение проекта "+p.title;banner.classList.remove("hidden")}else{bannerImage.removeAttribute("src");banner.classList.add("hidden")}}
 $("#projectCoverSymbol").textContent=p.symbol||"";
 const cover=$("#projectCover");let image=cover.querySelector(".project-cover-image");
 if(p.cover_url){if(!image){image=document.createElement("img");image.className="project-cover-image";image.alt="Обложка "+p.title;cover.prepend(image)}image.src=p.cover_url;image.classList.remove("hidden")}
 else if(image) image.remove();
 $("#projectFavorite").textContent=favorites.includes(p.id)?"♥ В избранном":"♡ В избранное";
 $("#projectFavorite").onclick=()=>{favorites=favorites.includes(p.id)?favorites.filter(x=>x!==p.id):[...favorites,p.id];save();$("#projectFavorite").textContent=favorites.includes(p.id)?"♥ В избранном":"♡ В избранное";render();toast(favorites.includes(p.id)?"Добавлено в избранное":"Удалено из избранного")};
 updateProjectEngagementUI();
 go("project",fromRoute);loadProjectEpisodes(p.id);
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
 root.innerHTML=ordered.map(s=>'<section class="episode-season"><h3>'+escapeHtml(s.title||("Сезон "+s.season_number))+'</h3>'+s.episodes.map(ep=>{
  const details='<span class="episode-number">'+String(ep.episode_number).padStart(2,"0")+'</span><div class="episode-info"><strong>'+escapeHtml(ep.title)+'</strong><small>'+escapeHtml(ep.description||"")+(ep.duration_seconds?" · "+Math.floor(ep.duration_seconds/60)+":"+String(ep.duration_seconds%60).padStart(2,"0"):"")+'</small></div>';
  let action='<span class="episode-state">Видео не подключено</span>';
  if(ep.video_url&&(isDirectVideoUrl(ep.video_url)||isBunnyEmbedUrl(ep.video_url)||kinescopeVideoId(ep.video_url)))action='<button type="button" class="episode-watch episode-watch-button" data-watch-episode="'+ep.id+'" data-video-url="'+escapeHtml(ep.video_url)+'" data-title="'+escapeHtml(ep.title)+'">Смотреть в ANIMIX ↗</button>';
  else if(ep.video_url)action='<a class="episode-watch" href="'+escapeHtml(ep.video_url)+'" target="_blank" rel="noopener noreferrer">Открыть видео ↗</a>';
  return '<article class="episode-item">'+details+action+'</article>';
 }).join("")+'</section>').join("");
}
async function sendEngagement(payload){
 // The edge endpoint only needs fetch; do not make likes depend on the Supabase JS client.
 const response=await fetch(SUPABASE_URL+"/functions/v1/animix-engagement",{
  method:"POST",
  headers:{"Content-Type":"application/json","apikey":SUPABASE_KEY},
  body:JSON.stringify({...payload,viewer_id:getViewerId()}),
  credentials:"omit",
  cache:"no-store"
 });
 const data=await response.json().catch(()=>({ok:false,error:"invalid_server_response"}));
 if(!response.ok||data.ok===false){
  const code=data.error||"request_failed";
  console.warn("ANIMIX engagement request failed:",response.status,code);
  const error=new Error(code);error.status=response.status;throw error;
 }
 return data||{ok:true};
}
let engagementLoadSequence=0;
async function loadEngagementCounts(shouldRender=true){
 const ids=projects.map(p=>String(p.id)).filter(id=>UUID_RE.test(id));
 if(!ids.length)return;
 const query=new URLSearchParams({select:"show_id,likes_count,views_count",show_id:"in.("+ids.join(",")+")"});
 try{
  const response=await fetch(SUPABASE_URL+"/rest/v1/engagement_counts?"+query.toString(),{
   method:"GET",
   headers:{"apikey":SUPABASE_KEY,"Accept":"application/json"},
   credentials:"omit",
   cache:"no-store"
  });
  if(!response.ok)throw new Error("counter_read_http_"+response.status);
  const data=await response.json();
  if(!Array.isArray(data))throw new Error("counter_read_invalid_response");
  const next=Object.create(null);
  ids.forEach(id=>{next[id]={likes:0,views:0}});
  data.forEach(row=>{next[String(row.show_id)]={likes:Number(row.likes_count||0),views:Number(row.views_count||0)}});
  engagementCounts=next;
  if(shouldRender)render();
  paintAllEngagementCounts();
  updateProjectEngagementUI();
 }catch(error){
  console.warn("Could not load ANIMIX engagement counts:",error.message||error);
 }
}
function updateProjectEngagementUI(){
 const id=currentDetailProjectId;
 const stats=$("#projectStats"),button=$("#projectLike");
 if(!id||!stats||!button)return;
 const value=engagementCounts[id]||{likes:0,views:0};
 stats.textContent=(value.likes||0)+" лайков · "+(value.views||0)+" просмотров";
 const liked=hasLikedShow(id);
 button.textContent=liked?"♥ Понравилось":"♡ Нравится";
 button.classList.toggle("liked",liked);
 button.setAttribute("aria-pressed",String(liked));
}
function paintAllEngagementCounts(){
 document.querySelectorAll("[data-show-likes]").forEach(element=>{
  const id=element.dataset.showLikes;
  const value=engagementCounts[id];
  if(value)element.textContent="♥ "+Number(value.likes||0);
 });
 if(currentDetailProjectId)updateProjectEngagementUI();
}
function paintLikeState(id,increment=false){
 const key=String(id);
 const current=engagementCounts[key]||{likes:0,views:0};
 if(increment)current.likes=(Number(current.likes)||0)+1;
 engagementCounts[key]=current;
 document.querySelectorAll("[data-like-show]").forEach(button=>{
  if(button.dataset.likeShow!==key)return;
  button.textContent="♥ Нравится";
  button.classList.add("liked");
  button.setAttribute("aria-pressed","true");
  document.querySelectorAll('[data-show-likes="'+key+'"]').forEach(count=>{count.textContent="♥ "+current.likes});
 });
 if(currentDetailProjectId===key)updateProjectEngagementUI();
}
async function likeShow(id){
 const key=String(id);
 if(!UUID_RE.test(key)){toast("Проект ещё загружается. Обнови страницу и попробуй снова.");return}
 if(hasLikedShow(key)){toast("Ты уже отметил этот проект.");return}
 if(pendingLikeIds.has(key))return;
 pendingLikeIds.add(key);
 document.querySelectorAll("[data-like-show]").forEach(button=>{if(button.dataset.likeShow===key)button.disabled=true});
 const detailButton=$("#projectLike");
 if(currentDetailProjectId===key&&detailButton)detailButton.disabled=true;
 try{
  const result=await sendEngagement({action:"like",target_type:"show",target_id:key});
  const alreadyLiked=!!result.already_liked;
  likedShowIds=[...new Set([...likedShowIds.map(String),key])];
  try{localStorage.setItem("animix_liked_shows",JSON.stringify(likedShowIds))}catch(e){}
  paintLikeState(key,!alreadyLiked);
  toast(alreadyLiked?"Эта оценка уже учтена.":"Спасибо за оценку!");
  // Refresh aggregate counters separately: a display refresh must never turn a saved like into an error.
  loadEngagementCounts(true).catch(error=>console.warn("ANIMIX count refresh failed after saved like:",error));
 }catch(error){
  const message=String(error.message||"");
  console.warn("ANIMIX like failed:",error.status||"",message);
  const friendly=message.includes("rate_limited")||message.includes("429")?"Слишком много действий. Попробуй чуть позже."
   :message.includes("origin_not_allowed")?"Адрес сайта не разрешён сервером."
   :message.includes("invalid_api_key")?"Ключ сайта не совпадает с настройками сервера."
   :message.includes("client_ip_unavailable")?"Сервер не смог определить подключение. Попробуй позже."
   :message.includes("server_not_configured")?"Сервис лайков временно не настроен."
   :message.includes("engagement_write_failed")?"База данных отклонила лайк. Проверь журнал сервера."
   :message.includes("Failed to fetch")?"Браузер не смог связаться с сервером. Проверь соединение и попробуй снова."
   :"Не удалось отправить оценку ("+(message||"ошибка сети") + ").";
  toast(friendly);
 }finally{
  pendingLikeIds.delete(key);
  document.querySelectorAll("[data-like-show]").forEach(button=>{if(button.dataset.likeShow===key)button.disabled=false});
  if(currentDetailProjectId===key&&detailButton)detailButton.disabled=false;
 }
}
function isDirectVideoUrl(raw){
 try{const u=new URL(raw);return u.protocol==="https:"&&/\.(mp4|webm|ogg)$/i.test(u.pathname)}catch(e){return false}
}
function isBunnyEmbedUrl(raw){
 try{const u=new URL(raw),parts=u.pathname.split("/").filter(Boolean);return u.protocol==="https:"&&u.hostname==="player.mediadelivery.net"&&parts.length===3&&parts[0]==="embed"&&/^\d+$/.test(parts[1])&&UUID_RE.test(parts[2])}catch(e){return false}
}
function kinescopeVideoId(raw){
 try{const u=new URL(raw),parts=u.pathname.split("/").filter(Boolean);return u.protocol==="https:"&&u.hostname==="kinescope.io"&&parts.length===2&&parts[0]==="embed"&&/^[A-Za-z0-9_-]{8,80}$/.test(parts[1])?parts[1]:null}catch(e){return null}
}
function getKinescopeFactory(){
 if(kinescopeFactoryPromise)return kinescopeFactoryPromise;
 kinescopeFactoryPromise=new Promise((resolve,reject)=>{
  let settled=false;
  const timer=setTimeout(()=>{if(!settled){settled=true;kinescopeFactoryPromise=null;reject(new Error("Плеер Kinescope не ответил. Проверь интернет и обнови страницу."))}},20000);
  const previous=window.onKinescopeIframeAPIReady;
  window.onKinescopeIframeAPIReady=function(factory){
   if(typeof previous==="function"){try{previous(factory)}catch(error){console.warn("Previous Kinescope callback failed:",error)}}
   if(settled)return;
   settled=true;clearTimeout(timer);resolve(factory);
  };
  const script=document.createElement("script");
  script.src="https://player.kinescope.io/latest/iframe.player.js";
  script.async=true;
  script.onerror=()=>{
   if(settled)return;
   settled=true;clearTimeout(timer);kinescopeFactoryPromise=null;
   reject(new Error("Не удалось загрузить плеер Kinescope."));
  };
  document.head.appendChild(script);
 });
 return kinescopeFactoryPromise;
}
function currentEpisodeTime(){return activePlayerKind==="bunny"||activePlayerKind==="kinescope"?activePlayerCurrentTime:($("#episodePlayer")?.currentTime||0)}
function episodeIsPlaying(){return activePlayerKind==="bunny"||activePlayerKind==="kinescope"?activePlayerPlaying:!!($("#episodePlayer")&&!$("#episodePlayer").paused&&!$("#episodePlayer").ended)}
async function openEpisodePlayer(url,title,episodeId){
 const nativeVideo=isDirectVideoUrl(url),bunnyVideo=isBunnyEmbedUrl(url),kinescopeId=kinescopeVideoId(url);
 if(!nativeVideo&&!bunnyVideo&&!kinescopeId){window.open(url,"_blank","noopener,noreferrer");return}
 closeEpisodePlayer();
 const modal=$("#videoModal"),player=$("#episodePlayer"),container=$("#bunnyPlayerContainer");
 if(!modal||!player||!container){window.open(url,"_blank","noopener,noreferrer");return}
 activeVideoEpisodeId=String(episodeId);
 activePlayerKind=kinescopeId?"kinescope":bunnyVideo?"bunny":"native";
 activePlayerPlaying=false;activePlayerCurrentTime=0;
 $("#videoTitle").textContent=title||"Серия ANIMIX";$("#viewStatus").textContent="Просмотр засчитывается после 5 секунд воспроизведения.";
 modal.classList.add("open");modal.setAttribute("aria-hidden","false");
 if(kinescopeId){
  player.pause();player.removeAttribute("src");player.load();player.classList.add("hidden");container.classList.remove("hidden");
  const host=document.createElement("div");host.id="kinescopePlayerHost";container.replaceChildren(host);
  try{
   const factory=await getKinescopeFactory();
   if(activeVideoEpisodeId!==String(episodeId))return;
   kinescopePlayerInstance=await factory.create("kinescopePlayerHost",{
    url:"https://kinescope.io/"+kinescopeId,
    size:{width:"100%",height:"100%"},
    fullscreenFallback:"pseudo",
    playsInline:true
   });
   if(activeVideoEpisodeId!==String(episodeId)){try{kinescopePlayerInstance?.destroy()}catch(e){}kinescopePlayerInstance=null;return}
   const kp=kinescopePlayerInstance;
   kp.on(kp.Events.FullscreenChange,event=>{const isFullscreen=!!event?.data?.isFullscreen;const button=$("#videoExpand");if(button){button.textContent=isFullscreen?"Свернуть":"Во весь экран";button.setAttribute("aria-pressed",String(isFullscreen))}});
   kp.on(kp.Events.Playing,()=>{activePlayerPlaying=true;startEpisodeViewSession()});
   kp.on(kp.Events.Pause,()=>{activePlayerPlaying=false});
   kp.on(kp.Events.Ended,()=>{activePlayerPlaying=false});
   kp.on(kp.Events.TimeUpdate,event=>{
    const seconds=Number(event?.data?.currentTime);
    if(Number.isFinite(seconds))activePlayerCurrentTime=seconds;
   });
   if(kp.Events.Error)kp.on(kp.Events.Error,()=>{$("#viewStatus").textContent="Kinescope не смог воспроизвести видео. Попробуй обновить страницу."});
  }catch(error){
   console.warn("Kinescope player failed:",error);
   $("#viewStatus").textContent=error.message||"Не удалось загрузить плеер Kinescope.";
  }
 }else if(bunnyVideo){
  player.pause();player.removeAttribute("src");player.load();player.classList.add("hidden");container.classList.remove("hidden");
  const frame=document.createElement("iframe");frame.src=url+(url.includes("?")?"&":"?")+"autoplay=false&playsinline=true&instance="+encodeURIComponent(String(Date.now()));frame.title=title||"Видео ANIMIX";
  frame.allow="autoplay; encrypted-media; picture-in-picture; fullscreen";frame.allowFullscreen=true;frame.referrerPolicy="strict-origin-when-cross-origin";container.replaceChildren(frame);
  if(window.playerjs?.Player){
   try{
    bunnyPlayerInstance=new window.playerjs.Player(frame);
    bunnyPlayerInstance.on("ready",()=>{
     bunnyPlayerInstance.on("play",()=>{activePlayerPlaying=true;startEpisodeViewSession()});
     bunnyPlayerInstance.on("pause",()=>{activePlayerPlaying=false});
     bunnyPlayerInstance.on("ended",()=>{activePlayerPlaying=false});
     bunnyPlayerInstance.on("timeupdate",payload=>{try{const info=typeof payload==="string"?JSON.parse(payload):payload||{};const seconds=Number(info.seconds??info.currentTime??0);if(Number.isFinite(seconds))activePlayerCurrentTime=seconds}catch(e){}});
     bunnyPlayerInstance.on("error",()=>{$("#viewStatus").textContent="Не удалось воспроизвести видео. Попробуй обновить страницу."});
    });
   }catch(error){console.warn("Bunny Player.js unavailable:",error);$("#viewStatus").textContent="Плеер загружен. Нажми ▶, чтобы начать просмотр."}
  }else $("#viewStatus").textContent="Плеер загружен. Нажми ▶, чтобы начать просмотр.";
 }else{
  container.replaceChildren();container.classList.add("hidden");player.classList.remove("hidden");player.src=url;player.load();
  player.play().catch(()=>{$("#viewStatus").textContent="Нажми ▶, чтобы начать просмотр."});
 }
 videoHeartbeatTimer=setInterval(videoHeartbeatTick,500);
}
async function startEpisodeViewSession(){
 if(!activeVideoEpisodeId||!db||activeViewSessionId||videoSessionStarting||viewCountCompleted)return;
 videoSessionStarting=true;
 try{
  const result=await sendEngagement({action:"start_view",target_type:"episode",target_id:activeVideoEpisodeId});
  activeViewSessionId=result.session_id;activeViewStartedAt=Date.now();activeViewHeartbeatCount=0;lastTrackedVideoTime=currentEpisodeTime();
 }catch(error){console.warn("Could not start view session:",error.message)}
 finally{videoSessionStarting=false}
}
async function videoHeartbeatTick(){
 if(!activeVideoEpisodeId||!episodeIsPlaying())return;
 if(!activeViewSessionId){await startEpisodeViewSession();return}
 const currentTime=currentEpisodeTime(),advanced=currentTime-lastTrackedVideoTime;
 if(advanced<0.4)return;lastTrackedVideoTime=currentTime;
 try{
  const beat=await sendEngagement({action:"heartbeat_view",session_id:activeViewSessionId});
  if(beat.heartbeat_accepted===false)return;
  activeViewHeartbeatCount=Number(beat.heartbeat_count||activeViewHeartbeatCount+1);
  if(!viewCountCompleted&&currentTime>=1&&Date.now()-activeViewStartedAt>=1000&&activeViewHeartbeatCount>=1){
   const completed=await sendEngagement({action:"complete_view",session_id:activeViewSessionId});
   viewCountCompleted=!!(completed.counted||completed.reason==="already_counted_today");activeViewSessionId=null;
   if(completed.counted){$("#viewStatus").textContent="Просмотр засчитан. Спасибо!";await loadEngagementCounts(true)}
   else if(viewCountCompleted)$("#viewStatus").textContent="Сегодня этот просмотр уже учтён.";
  }
 }catch(error){
  const msg=String(error.message||"");
  if(msg.includes("session_expired")||msg.includes("session_timed_out")||msg.includes("410")){activeViewSessionId=null;activeViewStartedAt=0;activeViewHeartbeatCount=0}
  else console.warn("View heartbeat failed:",msg);
 }
}
function closeEpisodePlayer(){
 if(videoHeartbeatTimer){clearInterval(videoHeartbeatTimer);videoHeartbeatTimer=null}
 try{bunnyPlayerInstance?.pause()}catch(e){}
 try{const result=kinescopePlayerInstance?.destroy();if(result&&typeof result.catch==="function")result.catch(()=>{})}catch(e){}
 bunnyPlayerInstance=null;kinescopePlayerInstance=null;activePlayerPlaying=false;activePlayerCurrentTime=0;activePlayerKind="native";
 const player=$("#episodePlayer");if(player){player.pause();player.removeAttribute("src");player.load();player.classList.remove("hidden")}
 const container=$("#bunnyPlayerContainer");if(container){container.replaceChildren();container.classList.add("hidden")}
 const modal=$("#videoModal");if(modal){modal.classList.remove("open","expanded");modal.setAttribute("aria-hidden","true")}const expandButton=$("#videoExpand");if(expandButton){expandButton.textContent="Увеличить плеер";expandButton.setAttribute("aria-pressed","false")}
 activeVideoEpisodeId=null;activeViewSessionId=null;activeViewStartedAt=0;activeViewHeartbeatCount=0;videoSessionStarting=false;lastTrackedVideoTime=0;viewCountCompleted=false;
}
if($("#projectLike"))$("#projectLike").onclick=()=>likeShow(currentDetailProjectId);
if($("#episodePlayer"))$("#episodePlayer").addEventListener("playing",startEpisodeViewSession);
if($("#videoClose"))$("#videoClose").onclick=closeEpisodePlayer;
$$("[data-video-close]").forEach(el=>el.addEventListener("click",closeEpisodePlayer));
function persistLastRoute(route){
 try{sessionStorage.setItem("animix_last_route",route)}catch(e){}
}
function go(page,fromRoute=false){
 const target=$("#"+page+"Page");if(!target)return;
 let route=location.hash||"#/home";
 if(!fromRoute){
  route="#/"+page;
  if(page==="project"){
   const project=projects.find(item=>String(item.id)===String(currentDetailProjectId));
   if(project)route="#/project/"+encodeURIComponent(project.slug||project.id);
  }
  if(location.hash!==route)window.history.pushState({animix:true,page}, "", route);
 }
 persistLastRoute(route);
 document.querySelectorAll(".page").forEach(p=>p.classList.remove("active"));
 target.classList.add("active");
 document.querySelectorAll("[data-page]").forEach(b=>b.classList.toggle("active",b.dataset.page===page));
 window.scrollTo({top:0,behavior:"smooth"});
 if(page==="favorites"||page==="history")render();
 if(page==="catalog")renderCatalog();
}
let pendingProjectSlug=null;
function restoreRoute(){
 let savedRoute=location.hash||"";
 if(!savedRoute||savedRoute==="#"){
  try{savedRoute=sessionStorage.getItem("animix_last_route")||""}catch(e){}
  if(savedRoute){
   try{window.history.replaceState(window.history.state||{},"",window.location.pathname+window.location.search+savedRoute)}catch(e){}
  }
 }
 if(!savedRoute)savedRoute="#/home";
 persistLastRoute(savedRoute);
 const route=savedRoute.replace(/^#\/?/,"");
 const parts=route.split("/");
 const page=parts[0]||"home";
 if(page==="project"&&parts[1]){
  let slug;
  try{slug=decodeURIComponent(parts.slice(1).join("/"))}catch(e){slug=parts.slice(1).join("/")}
  const project=projects.find(item=>String(item.slug)===slug||String(item.id)===slug);
  if(project){pendingProjectSlug=null;openDetail(project.id,true)}
  else{pendingProjectSlug=slug;go("home",true)}
  return;
 }
 pendingProjectSlug=null;
 const allowed=["home","catalog","news","favorites","history","suggest"];
 go(allowed.includes(page)?page:"home",true);
}
window.addEventListener("popstate",restoreRoute);
window.addEventListener("hashchange",restoreRoute);
window.addEventListener("pageshow",restoreRoute);
$$("[data-page]").forEach(b=>b.addEventListener("click",event=>{if(b.tagName==="A")event.preventDefault();go(b.dataset.page)}));
$$("[data-close]").forEach(b=>b.addEventListener("click",()=>$("#detailModal").classList.remove("open")));

$("[data-kind]").forEach(b=>b.onclick=()=>{activeKind=b.dataset.kind;$("[data-kind]").forEach(x=>x.classList.toggle("selected",x===b));renderCatalog()});
["#genreFilter","#statusFilter","#catalogSort"].forEach(selector=>$(selector)?.addEventListener("change",renderCatalog));
$("#searchInput").addEventListener("input",e=>{if(e.target.value.trim())go("catalog");renderCatalog()});
$("#profileButton").onclick=()=>toast("Регистрация не обязательна — можно смотреть без аккаунта");
$("#commentForm").onsubmit=e=>{e.preventDefault();const v=$("#commentInput").value.trim();if(!v)return;const arr=read("animix_news_comments",[]);arr.push({name:"Гость",text:v});localStorage.setItem("animix_news_comments",JSON.stringify(arr));$("#commentInput").value="";showComments();toast("Комментарий добавлен")};
function showComments(){const arr=read("animix_news_comments",[]);$("#newsComments").innerHTML=arr.length?arr.map(c=>`<div class="comment"><b>${escapeHtml(c.name)}</b>${escapeHtml(c.text)}</div>`).join():'<p class="empty-note">Пока здесь тихо. Стань первым, кто оставит комментарий.</p>'}
function escapeHtml(s){return s.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
$("#suggestForm").onsubmit=e=>{e.preventDefault();const inputs=e.target.querySelectorAll("input,textarea");const arr=read("animix_ideas",[]);arr.push({title:inputs[0].value,body:inputs[1].value,date:new Date().toISOString()});localStorage.setItem("animix_ideas",JSON.stringify(arr));e.target.reset();toast("Идея сохранена в этом браузере. Спасибо!")};
document.addEventListener("keydown",e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="k"){e.preventDefault();$("#searchInput").focus()}if(e.key==="Escape"){closeEpisodePlayer();$("#detailModal").classList.remove("open")}});
let projectRefreshPromise=null;
let lastLoadedProjectsSignature="";
async function loadProjectsFromDatabase(){
 if(!db)return;
 if(projectRefreshPromise)return projectRefreshPromise;
 projectRefreshPromise=(async()=>{
  const {data,error}=await db.from("shows").select("*").eq("is_published",true).order("published_at",{ascending:false,nullsFirst:false});
  if(error){console.warn("ANIMIX database unavailable:",error.message);return}
  if(!Array.isArray(data))return;
  const signature=JSON.stringify(data.map(s=>[s.id,s.slug,s.title,s.cover_url,s.banner_url,s.description,s.content_type,s.age_rating,s.status,s.genres,s.is_home_featured,s.published_at,s.updated_at]));
  const changed=signature!==lastLoadedProjectsSignature;
  lastLoadedProjectsSignature=signature;
  const previousFavorites=favorites.slice(),previousHistory=watchHistory.slice();
  projects=data.map(s=>({id:s.id,slug:s.slug,title:s.title,kind:s.content_type==="series"?"series":"film",year:new Date(s.published_at||s.created_at||Date.now()).getFullYear(),publishedAt:new Date(s.published_at||s.created_at||Date.now()).getTime(),rating:"",likes:0,symbol:"♛",glow:"#d6a85e",tag:s.status==="upcoming"?"СКОРО":"ANIMIX",description:s.description||"",progress:0,cover_url:s.cover_url||"",banner_url:s.banner_url||"",age_rating:s.age_rating,status:s.status==="upcoming"?"soon":s.status,genres:s.genres||[],is_home_featured:s.is_home_featured===true}));
  const zahorum=projects.find(p=>p.slug==="samyy-bogatyy-chelovek-zahoruma");
  if(zahorum){favorites=previousFavorites.map(x=>x===2?zahorum.id:x);watchHistory=previousHistory.map(x=>x===2?zahorum.id:x);save()}
  if(changed){
   render();
   if(currentDetailProjectId&&projects.some(p=>String(p.id)===String(currentDetailProjectId)))openDetail(currentDetailProjectId,true);
   else if(pendingProjectSlug)restoreRoute();
  }
  await loadEngagementCounts(false);
 })();
 try{await projectRefreshPromise}finally{projectRefreshPromise=null}
}
let lastProjectRefreshRequestedAt=0;
function refreshProjectsWhenVisible(){
 if(document.visibilityState==="hidden")return;
 const now=Date.now();
 if(now-lastProjectRefreshRequestedAt<2500)return;
 lastProjectRefreshRequestedAt=now;
 loadProjectsFromDatabase().catch(error=>console.warn("ANIMIX live project refresh failed:",error));
}
document.addEventListener("visibilitychange",refreshProjectsWhenVisible);
window.addEventListener("focus",refreshProjectsWhenVisible);
setInterval(refreshProjectsWhenVisible,30000);
render();showComments();restoreRoute();loadEngagementCounts(true);loadProjectsFromDatabase();