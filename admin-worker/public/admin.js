const SUPABASE_URL="https://ibujqngydrjbverrdnzz.supabase.co";
const SUPABASE_KEY="sb_publishable_GbigO3xUt-Nt2CvckzhUXQ_orpjh4kS";
let db=null, dbPromise=null;
async function getDb(){
 if(db)return db;
 if(!dbPromise)dbPromise=(async()=>{
   let mod;
   try{mod=await import("https://esm.sh/@supabase/supabase-js@2.120.1?bundle")}
   catch(firstError){
     try{mod=await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/+esm")}
     catch(secondError){throw new Error("Не удалось загрузить модуль авторизации. Проверь интернет/VPN и обнови страницу. "+secondError.message)}
   }
   if(!mod.createClient)throw new Error("Библиотека Supabase загрузилась некорректно.");
   db=mod.createClient(SUPABASE_URL,SUPABASE_KEY);
   return db;
 })();
 return dbPromise;
}
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
let currentUser=null,projects=[],seasons=[];
function message(el,text,error=false){el.textContent=text;el.className="status "+(error?"error":"ok");el.scrollIntoView({block:"nearest",behavior:"smooth"})}
function slugify(s){const map={а:"a",б:"b",в:"v",г:"g",д:"d",е:"e",ё:"e",ж:"zh",з:"z",и:"i",й:"y",к:"k",л:"l",м:"m",н:"n",о:"o",п:"p",р:"r",с:"s",т:"t",у:"u",ф:"f",х:"kh",ц:"ts",ч:"ch",ш:"sh",щ:"shch",ъ:"",ы:"y",ь:"",э:"e",ю:"yu",я:"ya"};return s.toLowerCase().split("").map(c=>map[c]??c).join("").replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"")}
function showTab(name){$$(".tab").forEach(b=>b.classList.toggle("active",b.dataset.tab===name));["projects","editor","episodes"].forEach(n=>$("#"+n+"Tab").classList.toggle("hidden",n!==name))}
$$(".tab").forEach(b=>b.onclick=()=>showTab(b.dataset.tab));
async function verifySession(){
 try{
   await getDb();
   db.auth.onAuthStateChange((_event,session)=>{if(session&&!currentUser)enterAdmin(session.user)});
   const {data:{session}}=await db.auth.getSession();
   if(session)await enterAdmin(session.user);
 }catch(error){message($("#authStatus"),error.message||"Не удалось подключиться к Supabase.",true)}
}
async function enterAdmin(user){const {data:role,error}=await db.from("admin_users").select("role").eq("user_id",user.id).maybeSingle();if(error||!role){await db.auth.signOut();$("#authView").classList.remove("hidden");$("#adminView").classList.add("hidden");message($("#authStatus"),"У этой почты пока нет прав администратора. Владелец должен добавить её в список доступа.",true);return}currentUser=user;$("#who").textContent=user.email+" · "+role.role;$("#authView").classList.add("hidden");$("#adminView").classList.remove("hidden");$("#logout").classList.remove("hidden");await loadProjects()}
$("#login").onclick=async()=>{
 const btn=$("#login"),email=$("#email").value.trim(),password=$("#password").value;
 if(!email||!password){message($("#authStatus"),"Введи электронную почту и пароль.",true);return}
 btn.disabled=true;message($("#authStatus"),"Подключаюсь и проверяю данные…");
 try{await getDb();const {data,error}=await db.auth.signInWithPassword({email,password});if(error)throw error;await enterAdmin(data.user)}
 catch(error){message($("#authStatus"),"Войти не удалось: "+(error.message||"неизвестная ошибка"),true)}
 finally{btn.disabled=false}
};
$("#logout").onclick=async()=>{try{await db.auth.signOut()}catch(e){}location.reload()};
async function loadProjects(){const {data,error}=await db.from("shows").select("*").order("created_at",{ascending:false});if(error){$("#projectList").innerHTML='<div class="empty">Не удалось загрузить каталог: '+error.message+'</div>';return}projects=data||[];renderProjects();fillShowSelects()}
function renderProjects(){const root=$("#projectList");if(!projects.length){root.innerHTML='<div class="empty">Проектов пока нет. Создай первый через вкладку «Добавить проект».</div>';return}root.innerHTML=projects.map(p=>'<article class="project"><img class="thumb" src="'+(p.cover_url||"")+'" alt=""><div style="min-width:0;flex:1"><strong>'+esc(p.title)+'</strong><small>'+esc(p.status)+(p.is_published?" · опубликован":" · черновик")+'</small><div class="actions"><button class="btn secondary" data-edit="'+p.id+'">Изменить</button><button class="btn secondary" data-publish="'+p.id+'">'+(p.is_published?"Снять":"Опубликовать")+'</button></div></div></article>').join("");$$("[data-edit]").forEach(b=>b.onclick=()=>editShow(b.dataset.edit));$$("[data-publish]").forEach(b=>b.onclick=()=>togglePublish(b.dataset.publish))}
function fillShowSelects(){const opts=projects.map(p=>'<option value="'+p.id+'">'+esc(p.title)+'</option>').join("");$("#seasonShow").innerHTML=opts;loadSeasons()}
function resetShow(){ $("#showForm").reset();$("#showId").value="";$("#editorTitle").textContent="Новый проект";$("#coverPreview").classList.add("hidden");$("#showStatus").textContent=""}
function editShow(id){const p=projects.find(x=>x.id===id);if(!p)return;showTab("editor");$("#editorTitle").textContent="Редактировать проект";$("#showId").value=p.id;$("#title").value=p.title;$("#slug").value=p.slug;$("#kind").value=p.content_type;$("#age").value=p.age_rating;$("#status").value=p.status;$("#genres").value=(p.genres||[]).join(", ");$("#description").value=p.description||"";$("#published").checked=p.is_published;$("#coverPreview").src=p.cover_url||"";$("#coverPreview").classList.toggle("hidden",!p.cover_url)}
$("#title").addEventListener("input",()=>{if(!$("#showId").value)$("#slug").value=slugify($("#title").value)});
$("#cover").onchange=()=>{const file=$("#cover").files[0];if(!file)return;$("#coverPreview").src=URL.createObjectURL(file);$("#coverPreview").classList.remove("hidden")};
$("#resetForm").onclick=resetShow;
$("#showForm").onsubmit=async e=>{e.preventDefault();const st=$("#showStatus");message(st,"Сохраняю проект…");const id=$("#showId").value||null;const title=$("#title").value.trim(),slug=$("#slug").value.trim(),file=$("#cover").files[0];let coverUrl=projects.find(p=>p.id===id)?.cover_url||null;if(file){if(file.size>10*1024*1024){message(st,"Обложка должна быть меньше 10 МБ.",true);return}const ext=file.name.split(".").pop().toLowerCase(),path="covers/"+slug+"-"+Date.now()+"."+ext;const {error:upErr}=await db.storage.from("animix-images").upload(path,file,{upsert:true,contentType:file.type});if(upErr){message(st,"Ошибка загрузки обложки: "+upErr.message,true);return}coverUrl=db.storage.from("animix-images").getPublicUrl(path).data.publicUrl}
const row={title,slug,description:$("#description").value.trim(),cover_url:coverUrl,content_type:$("#kind").value,age_rating:$("#age").value,genres:$("#genres").value.split(",").map(x=>x.trim()).filter(Boolean),status:$("#status").value,is_published:$("#published").checked,published_at:$("#published").checked?new Date().toISOString():null,updated_at:new Date().toISOString()};if(id)row.id=id;const {error}=await db.from("shows").upsert(row).select().single();if(error){message(st,"Не удалось сохранить: "+error.message,true);return}message(st,"Проект сохранён.");resetShow();await loadProjects();showTab("projects")};
async function togglePublish(id){const p=projects.find(x=>x.id===id);const next=!p.is_published;const {error}=await db.from("shows").update({is_published:next,published_at:next?new Date().toISOString():null}).eq("id",id);if(error){alert(error.message);return}await loadProjects()}
$("#refresh").onclick=loadProjects;
async function loadSeasons(){const showId=$("#seasonShow").value;if(!showId){$("#episodeSeason").innerHTML="";$("#episodeList").innerHTML="";return}const {data,error}=await db.from("seasons").select("*").eq("show_id",showId).order("season_number");if(error){message($("#seasonStatus"),error.message,true);return}seasons=data||[];$("#episodeSeason").innerHTML=seasons.map(s=>'<option value="'+s.id+'">Сезон '+s.season_number+(s.title?" — "+esc(s.title):"")+'</option>').join("");await loadEpisodes()}
$("#seasonShow").onchange=loadSeasons;
$("#seasonForm").onsubmit=async e=>{e.preventDefault();const {error}=await db.from("seasons").insert({show_id:$("#seasonShow").value,season_number:+$("#seasonNumber").value,title:"Сезон "+$("#seasonNumber").value});if(error){message($("#seasonStatus"),error.message,true);return}message($("#seasonStatus"),"Сезон создан.");await loadSeasons()};
$("#episodeForm").onsubmit=async e=>{e.preventDefault();const st=$("#episodeStatus"),id=$("#episodeSeason").value;if(!id){message(st,"Сначала создай сезон.",true);return}const row={season_id:id,episode_number:+$("#episodeNumber").value,title:$("#episodeTitle").value.trim(),description:$("#episodeDescription").value.trim(),video_url:$("#videoUrl").value.trim()||null,duration_seconds:$("#duration").value?+$("#duration").value:null,is_published:$("#episodePublished").checked,published_at:$("#episodePublished").checked?new Date().toISOString():null};const {error}=await db.from("episodes").insert(row);if(error){message(st,error.message,true);return}message(st,"Серия сохранена.");e.target.reset();$("#episodePublished").checked=false;await loadEpisodes()};
async function loadEpisodes(){const id=$("#episodeSeason").value;if(!id){$("#episodeList").innerHTML='<div class="empty">Сначала создай сезон.</div>';return}const {data,error}=await db.from("episodes").select("*").eq("season_id",id).order("episode_number");if(error){$("#episodeList").textContent=error.message;return}$("#episodeList").innerHTML=data.length?data.map(ep=>'<div class="episode"><div><b>'+String(ep.episode_number).padStart(2,"0")+'. '+esc(ep.title)+'</b><small style="display:block;color:var(--muted)">'+(ep.is_published?"Опубликована":"Черновик")+'</small></div><button class="btn secondary" data-ep-pub="'+ep.id+'" data-current="'+ep.is_published+'">'+(ep.is_published?"Скрыть":"Опубликовать")+'</button></div>').join(""):'<div class="empty">В этом сезоне пока нет серий.</div>';$$("[data-ep-pub]").forEach(b=>b.onclick=async()=>{const pub=b.dataset.current!=="true";const {error}=await db.from("episodes").update({is_published:pub,published_at:pub?new Date().toISOString():null}).eq("id",b.dataset.epPub);if(error){alert(error.message);return}loadEpisodes()})}
function esc(s){return String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
verifySession();
