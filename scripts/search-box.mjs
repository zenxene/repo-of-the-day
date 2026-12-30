// Site-wide search box (right side of the top bar): shared by the main site (generate.mjs) and Blog (blog.mjs); index is search-index.json at the site root.
// prefix: path prefix relative to the site root (home '', first-level section '../', Blog vendor page '../../').
// Result item structure: type badge + title + summary (sr-type / sr-title / sr-desc); the selected item is highlighted with aria-selected.
export function searchBoxHtml(prefix) {
  return `<div class="searchbox"><input type="search" id="global-search" placeholder="搜索全站 · ⌘K" aria-label="搜索全站" aria-keyshortcuts="Control+K Meta+K" autocomplete="off" aria-expanded="false" aria-controls="search-results"><div class="search-results" id="search-results" role="listbox" aria-label="搜索结果" aria-live="polite" hidden></div></div>`
    + `<script>(function(){var inp=document.getElementById('global-search'),box=document.getElementById('search-results'),idx=null,loading=null,active=-1,hits=[];
function esc(s){return String(s||'').replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
function close(){box.hidden=true;inp.setAttribute('aria-expanded','false');active=-1}
function load(){if(idx)return Promise.resolve(idx);if(!loading)loading=fetch('${prefix}search-index.json').then(function(r){if(!r.ok)throw new Error('HTTP '+r.status);return r.json()}).then(function(d){idx=Array.isArray(d)?d:[];return idx});return loading}
function render(){var q=inp.value.trim().toLowerCase();if(!q){close();return}
load().then(function(data){if(inp.value.trim().toLowerCase()!==q)return;hits=data.filter(function(x){return (x.title+' '+x.desc+' '+x.type).toLowerCase().indexOf(q)>-1}).slice(0,12);
box.innerHTML=hits.length?hits.map(function(x,i){var href=/^https?:\\/\\//i.test(x.url)?x.url:'${prefix}'+x.url;return '<a role="option" aria-selected="'+(i===active)+'" data-index="'+i+'" href="'+esc(href)+'"><span class="sr-type">'+esc(x.type)+'</span><span class="sr-title">'+esc(x.title)+'</span><span class="sr-desc">'+esc(x.desc)+'</span></a>'}).join(''):'<div class="search-empty">没有找到匹配内容</div>';
box.hidden=false;inp.setAttribute('aria-expanded','true');
}).catch(function(){box.innerHTML='<div class="search-empty">搜索索引暂不可用，请稍后重试。</div>';box.hidden=false;inp.setAttribute('aria-expanded','true')})}
function move(delta){if(box.hidden||!hits.length)return;active=active<0?(delta>0?0:hits.length-1):(active+delta+hits.length)%hits.length;box.querySelectorAll('[role="option"]').forEach(function(a,i){a.setAttribute('aria-selected',String(i===active))});var chosen=box.querySelector('[data-index="'+active+'"]');if(chosen)chosen.scrollIntoView({block:'nearest'})}
inp.addEventListener('input',function(){active=-1;render()});
inp.addEventListener('keydown',function(e){if(e.key==='ArrowDown'){e.preventDefault();move(1)}else if(e.key==='ArrowUp'){e.preventDefault();move(-1)}else if(e.key==='Enter'&&!box.hidden){e.preventDefault();var a=box.querySelector('[data-index="'+(active<0?0:active)+'"]');if(a)location.href=a.href}else if(e.key==='Escape'){close();inp.blur()}});
document.addEventListener('keydown',function(e){if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();inp.focus();inp.select()}});
document.addEventListener('click',function(e){if(!box.contains(e.target)&&e.target!==inp)close()});
inp.addEventListener('focus',function(){if(inp.value.trim())render()});
})();</script>`;
}

// Center the current section when the top bar scrolls horizontally (on phones the nav is wider than the screen; resting at the far left would hide the highlighted item).
export function centerActiveNavScript() {
  return `<script>(function(){var a=document.querySelector('.topnav a.active');if(!a)return;var n=a.parentNode;if(n.scrollWidth>n.clientWidth){var r=a.getBoundingClientRect(),nr=n.getBoundingClientRect();n.scrollLeft+=Math.round((r.left+r.width/2)-(nr.left+nr.width/2))}})();</script>`;
}