const WORKBENCH_THEME_KEY = 'little-workbench-theme-v1';
const THEMES = {
  stardew:{
    hero:'assets/workbench/stardew-hero.jpg',heroAlt:'星露谷农场风景',brand:'assets/workbench/stardew-star.png',note:'assets/workbench/stardew-home.png',
    badge:'鹈鹕镇来信',color:'#435637',label:'星露谷',
    icons:{home:'assets/workbench/stardew-home.png',ledger:'assets/workbench/stardew-ledger.png',todo:'assets/workbench/stardew-todo.png',diary:'assets/workbench/stardew-diary.png',review:'assets/workbench/stardew-star.png'}
  },
  chiikawa:{
    hero:'assets/workbench/chiikawa-hero.jpg',heroAlt:'Chiikawa 和朋友们在海边',brand:'assets/workbench/chiikawa-home.jpg',note:'assets/workbench/chiikawa-ledger.jpg',
    badge:'今天也要开心呀',color:'#f4dfe7',label:'Chiikawa',
    icons:{home:'assets/workbench/chiikawa-home.jpg',ledger:'assets/workbench/chiikawa-ledger.jpg',todo:'assets/workbench/chiikawa-todo.jpg',diary:'assets/workbench/chiikawa-diary.jpg',review:'assets/workbench/chiikawa-review.jpg'}
  }
};
const MODULES = [
  {id:'home',label:'工作台首页',shortLabel:'首页',src:null,title:'今天，也慢慢生活。',kicker:'MY LITTLE SPACE'},
  {id:'ledger',label:'小账本',shortLabel:'小账本',src:'index.html?workbench=1',title:'每一笔，都有迹可循。',kicker:'MY LITTLE LEDGER'},
  {id:'todo',label:'每日待办',shortLabel:'待办',src:'daily-todo.html?workbench=1',title:'把今天，安排得明白一点。',kicker:'MY DAILY MOMENTS'},
  {id:'diary',label:'日记本',shortLabel:'日记',src:'diary.html?workbench=1',title:'把日子，写成自己的故事。',kicker:'MELLOW MOMENTS'},
  {id:'review',label:'RE:VIEW',shortLabel:'Review',src:'review.html?workbench=1',title:'书与电影，都值得留下回响。',kicker:'BOOKS · FILMS · NOTES'}
];
const summaries = {ledger:null,todo:null};
const frames = new Map();
let currentView = 'home';
let currentTheme = THEMES[document.documentElement.dataset.theme] ? document.documentElement.dataset.theme : 'stardew';
let toastTimer;
const initialCalendarDate = new Date();
let selectedCalendarDate = calendarDateKey(initialCalendarDate);
let calendarCursor = new Date(initialCalendarDate.getFullYear(),initialCalendarDate.getMonth(),1);
let pendingTodoRequest = null;

function moduleById(id){ return MODULES.find(module => module.id === id) || MODULES[0]; }
function iconFor(moduleId){ return THEMES[currentTheme].icons[moduleId]; }
function buildNavigation(){
  const markup = MODULES.map(module => `<button class="nav-item" type="button" data-open-view="${module.id}" aria-current="false"><img data-nav-icon="${module.id}" src="${iconFor(module.id)}" alt=""><span>${module.label}</span><span class="nav-arrow">›</span></button>`).join('');
  document.getElementById('primaryNav').innerHTML = markup;
  document.getElementById('mobileNav').innerHTML = MODULES.map(module => `<button class="nav-item" type="button" data-open-view="${module.id}" aria-current="false"><img data-mobile-nav-icon="${module.id}" src="${iconFor(module.id)}" alt=""><span>${module.shortLabel}</span></button>`).join('');
}
function showToast(message){
  const toast = document.getElementById('workbenchToast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'),1500);
}
function calendarDateKey(date){
  const year = date.getFullYear();
  const month = String(date.getMonth()+1).padStart(2,'0');
  const day = String(date.getDate()).padStart(2,'0');
  return `${year}-${month}-${day}`;
}
function calendarDateFromKey(key){
  const [year,month,day] = key.split('-').map(Number);
  return new Date(year,month-1,day);
}
function isCalendarDateKey(value){
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(calendarDateFromKey(value).getTime()) && calendarDateKey(calendarDateFromKey(value)) === value;
}
function calendarDateLabel(key,withYear = false){
  return new Intl.DateTimeFormat('zh-CN',{year:withYear ? 'numeric' : undefined,month:'long',day:'numeric',weekday:'long'}).format(calendarDateFromKey(key));
}
function normalizeCalendarDays(value){
  const days = {};
  if(!value || typeof value !== 'object' || Array.isArray(value)) return days;
  for(const [key,day] of Object.entries(value)){
    if(!isCalendarDateKey(key) || !day || !['total','completed','pending'].every(field => finiteNumber(day[field]) && day[field] >= 0)) continue;
    const tasks = Array.isArray(day.tasks) ? day.tasks.filter(task => task && typeof task.text === 'string' && typeof task.completed === 'boolean').map(task => ({text:task.text,completed:task.completed})) : [];
    days[key] = {total:day.total,completed:day.completed,pending:day.pending,tasks};
  }
  return days;
}
function selectedCalendarSummary(){
  return summaries.todo?.days?.[selectedCalendarDate] || {total:0,completed:0,pending:0,tasks:[]};
}
function renderSelectedCalendarDay(){
  const day = selectedCalendarSummary();
  const today = calendarDateKey(new Date());
  const past = selectedCalendarDate < today;
  document.getElementById('selectedDayKicker').textContent = `${selectedCalendarDate.slice(0,4)} · ${selectedCalendarDate === today ? 'TODAY' : past ? 'PAST DAYS' : 'AHEAD'}`;
  document.getElementById('selectedDayDate').textContent = calendarDateLabel(selectedCalendarDate);
  document.getElementById('selectedDaySummary').textContent = day.total
    ? `${day.total} 项安排 · ${day.pending} 项待完成 · ${day.completed} 项已完成`
    : '这一天还没有安排';
  const list = document.getElementById('selectedDayTasks');
  const items = day.tasks.map(task => {
    const item = document.createElement('li');
    item.className = `selected-day-task${task.completed ? ' is-completed' : ''}`;
    const marker = document.createElement('span');
    marker.className = 'selected-task-marker';
    marker.setAttribute('aria-hidden','true');
    const text = document.createElement('span');
    text.className = 'selected-task-text';
    text.textContent = task.text;
    const status = document.createElement('span');
    status.className = 'selected-task-status';
    status.textContent = task.completed ? '已完成' : '待完成';
    item.append(marker,text,status);
    return item;
  });
  list.replaceChildren(...items);
  list.hidden = items.length === 0;
  const empty = document.getElementById('selectedDayEmpty');
  empty.hidden = items.length > 0;
  empty.textContent = past ? '这一天没有留下待办。' : '给这一天留一点从容，也可以加上一件小事。';
  document.getElementById('selectedDayHint').textContent = past ? '历史清单仅供回顾，不能新建待办。' : '新待办会保存到当前选中的日期。';
  document.getElementById('addDateTodo').disabled = past;
}
function renderHomeCalendar(){
  const year = calendarCursor.getFullYear();
  const month = calendarCursor.getMonth();
  const today = calendarDateKey(new Date());
  const days = summaries.todo?.days || {};
  document.getElementById('homeCalendarTitle').textContent = `${year}年 ${month+1}月`;
  const fragment = document.createDocumentFragment();
  const offset = (new Date(year,month,1).getDay()+6)%7;
  const dayCount = new Date(year,month+1,0).getDate();
  for(let index=0;index<offset;index++){
    const blank = document.createElement('span');
    blank.className = 'home-calendar-blank';
    blank.setAttribute('aria-hidden','true');
    fragment.append(blank);
  }
  for(let number=1;number<=dayCount;number++){
    const key = calendarDateKey(new Date(year,month,number));
    const day = days[key] || {total:0,pending:0,tasks:[]};
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'home-calendar-day';
    button.dataset.calendarDate = key;
    button.classList.toggle('is-today',key === today);
    button.classList.toggle('is-selected',key === selectedCalendarDate);
    button.setAttribute('aria-pressed',String(key === selectedCalendarDate));
    button.setAttribute('aria-label',`${calendarDateLabel(key,true)}，${day.total} 项任务，${day.pending} 项待完成`);
    if(key === today) button.setAttribute('aria-current','date');

    const top = document.createElement('span');
    top.className = 'home-calendar-date-line';
    const dateNumber = document.createElement('span');
    dateNumber.className = 'home-calendar-number';
    dateNumber.textContent = number;
    top.append(dateNumber);
    if(day.total){
      const count = document.createElement('span');
      count.className = 'home-calendar-count';
      count.textContent = day.total;
      top.append(count);
    }

    const previews = document.createElement('span');
    previews.className = 'home-calendar-previews';
    day.tasks.slice(0,2).forEach(task => {
      const preview = document.createElement('span');
      preview.className = `home-calendar-task${task.completed ? ' is-completed' : ''}`;
      preview.textContent = task.text;
      preview.title = task.text;
      previews.append(preview);
    });
    if(day.total > 2){
      const more = document.createElement('span');
      more.className = 'home-calendar-more';
      more.textContent = `+${day.total-2}`;
      previews.append(more);
    }
    const dots = document.createElement('span');
    dots.className = 'home-calendar-dots';
    dots.setAttribute('aria-hidden','true');
    day.tasks.slice(0,3).forEach(task => {
      const dot = document.createElement('i');
      if(task.completed) dot.className = 'is-completed';
      dots.append(dot);
    });
    button.append(top,previews,dots);
    fragment.append(button);
  }
  document.getElementById('homeCalendarGrid').replaceChildren(fragment);
  renderSelectedCalendarDay();
}
function selectHomeCalendarDate(key){
  if(!isCalendarDateKey(key)) return;
  selectedCalendarDate = key;
  document.querySelectorAll('[data-calendar-date]').forEach(button => {
    const selected = button.dataset.calendarDate === key;
    button.classList.toggle('is-selected',selected);
    button.setAttribute('aria-pressed',String(selected));
  });
  renderSelectedCalendarDay();
}
function changeHomeCalendarMonth(delta){
  calendarCursor = new Date(calendarCursor.getFullYear(),calendarCursor.getMonth()+delta,1);
  renderHomeCalendar();
}
function returnHomeCalendarToday(){
  const today = new Date();
  selectedCalendarDate = calendarDateKey(today);
  calendarCursor = new Date(today.getFullYear(),today.getMonth(),1);
  renderHomeCalendar();
}
function flushPendingTodoRequest(){
  if(!pendingTodoRequest) return;
  const frame = frames.get('todo');
  if(!frame || frame.dataset.ready !== 'true') return;
  sendToFrame(frame,{type:'workbench:open-todo',...pendingTodoRequest});
  pendingTodoRequest = null;
}
function openTodoFromCalendar(create){
  const today = calendarDateKey(new Date());
  if(create && selectedCalendarDate < today){
    renderSelectedCalendarDay();
    showToast('历史清单为只读状态');
    return;
  }
  pendingTodoRequest = {date:selectedCalendarDate,create};
  openView('todo');
  flushPendingTodoRequest();
}
function sendToFrame(frame,message){
  if(frame && frame.contentWindow) frame.contentWindow.postMessage(message,'*');
}
function applyTheme(theme,persist = true,notify = false){
  if(!THEMES[theme]) return;
  currentTheme = theme;
  document.documentElement.dataset.theme = theme;
  const config = THEMES[theme];
  if(persist) WorkbenchStorage.save(WORKBENCH_THEME_KEY,theme);
  document.querySelector('meta[name="theme-color"]').content = config.color;
  document.querySelector('link[rel="icon"]').href = config.brand;
  for(const id of ['brandIcon','mobileBrandIcon']) document.getElementById(id).src = config.brand;
  for(const id of ['heroImage','sidebarScene']){
    const image = document.getElementById(id);
    image.src = config.hero;
    image.alt = config.heroAlt;
  }
  document.getElementById('heroBadgeIcon').src = config.brand;
  document.getElementById('heroBadgeText').textContent = config.badge;
  document.getElementById('noteIcon').src = config.note;
  document.getElementById('ledgerIcon').src = config.icons.ledger;
  document.getElementById('todoIcon').src = config.icons.todo;
  document.querySelectorAll('[data-nav-icon]').forEach(image => { image.src = config.icons[image.dataset.navIcon]; });
  document.querySelectorAll('[data-mobile-nav-icon]').forEach(image => { image.src = config.icons[image.dataset.mobileNavIcon]; });
  document.querySelectorAll('[data-set-theme]').forEach(button => button.setAttribute('aria-pressed',String(button.dataset.setTheme === theme)));
  frames.forEach(frame => sendToFrame(frame,{type:'workbench:theme',theme}));
  if(notify) showToast(`已换上${config.label}主题`);
}
function ensureFrame(moduleId){
  if(frames.has(moduleId)) return frames.get(moduleId);
  const module = moduleById(moduleId);
  if(!module.src) return null;
  const frame = document.createElement('iframe');
  frame.className = 'module-frame';
  frame.dataset.module = moduleId;
  frame.title = module.label;
  frame.src = `${module.src}&theme=${currentTheme}`;
  frame.hidden = true;
  frame.addEventListener('load',() => {
    frame.dataset.ready = 'true';
    sendToFrame(frame,{type:'workbench:theme',theme:currentTheme});
    sendToFrame(frame,{type:'workbench:summary-request'});
    if(module.id === 'todo') flushPendingTodoRequest();
  });
  document.getElementById('moduleFrames').append(frame);
  frames.set(moduleId,frame);
  return frame;
}
function openView(view,updateHash = true){
  const module = moduleById(view);
  currentView = module.id;
  document.getElementById('homeView').hidden = module.id !== 'home';
  document.getElementById('moduleView').hidden = module.id === 'home';
  document.getElementById('pageTitle').textContent = module.title;
  document.getElementById('pageKicker').textContent = module.kicker;
  document.querySelectorAll('.nav-item[data-open-view]').forEach(button => {
    const active = button.dataset.openView === module.id;
    button.classList.toggle('active',active);
    if(active) button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  });
  frames.forEach((frame,id) => { frame.hidden = id !== module.id; });
  if(module.src){
    const frame = ensureFrame(module.id);
    frame.hidden = false;
    sendToFrame(frame,{type:'workbench:theme',theme:currentTheme});
  }
  if(updateHash && location.hash !== `#${module.id}`) history.replaceState(null,'',`#${module.id}`);
  if(module.id === 'home'){
    renderLedgerSummary();
    renderTodoSummary();
    renderHomeCalendar();
    window.scrollTo({top:0,behavior:'instant'});
  }
}
function finiteNumber(value){ return typeof value === 'number' && Number.isFinite(value); }
function formatMoney(cents,withSign = false){
  const sign = withSign && cents > 0 ? '+' : cents < 0 ? '-' : '';
  return `${sign}¥${(Math.abs(cents)/100).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2})}`;
}
function renderLedgerSummary(){
  const summary = summaries.ledger;
  if(!summary) return;
  document.getElementById('ledgerBalance').textContent = formatMoney(summary.balance,true);
  document.getElementById('ledgerBalance').style.color = summary.balance < 0 ? 'var(--expense)' : 'var(--text)';
  document.getElementById('ledgerIncome').textContent = formatMoney(summary.income);
  document.getElementById('ledgerExpense').textContent = formatMoney(summary.expense);
  document.getElementById('ledgerName').textContent = summary.ledgerName || '日常账本';
  document.getElementById('ledgerCount').textContent = summary.transactionCount ? `本月 ${summary.transactionCount} 笔` : '本月暂无流水';
  document.getElementById('ledgerCardSubtitle').textContent = summary.transactionCount ? '本月收支' : '记下第一笔吧';
}
function renderTodoSummary(){
  const summary = summaries.todo;
  if(!summary) return;
  document.getElementById('todoPending').textContent = summary.pending;
  document.getElementById('todoCompleted').textContent = summary.completed;
  document.getElementById('todoPercent').textContent = `${summary.percent}%`;
  document.getElementById('todoProgressBar').style.width = `${summary.percent}%`;
  const track = document.getElementById('todoProgressTrack');
  track.setAttribute('aria-valuenow',String(summary.percent));
  track.setAttribute('aria-valuetext',`共 ${summary.total} 项任务，已完成 ${summary.completed} 项`);
  document.getElementById('todoMessage').textContent = summary.total === 0
    ? '今天还没有安排，去写下第一件事吧。'
    : summary.pending === 0 ? '今天的清单全部完成，辛苦啦。' : `今天共 ${summary.total} 项，已经完成 ${summary.completed} 项。`;
}
window.addEventListener('message',event => {
  const data = event.data;
  if(!data || data.type !== 'workbench:summary' || !data.summary) return;
  const entry = [...frames.entries()].find(([,frame]) => frame.contentWindow === event.source);
  if(!entry || entry[0] !== data.module) return;
  const summary = data.summary;
  if(data.module === 'ledger'){
    if(!['income','expense','balance','transactionCount'].every(key => finiteNumber(summary[key]))) return;
    summaries.ledger = summary;
    renderLedgerSummary();
  }else if(data.module === 'todo'){
    if(!['pending','completed','total','percent'].every(key => finiteNumber(summary[key]))) return;
    summaries.todo = {...summary,days:normalizeCalendarDays(summary.days)};
    renderTodoSummary();
    renderHomeCalendar();
  }
});
document.addEventListener('click',event => {
  const viewButton = event.target.closest('[data-open-view]');
  if(viewButton){ openView(viewButton.dataset.openView); return; }
  const themeButton = event.target.closest('[data-set-theme]');
  if(themeButton) applyTheme(themeButton.dataset.setTheme,true,true);
});
document.getElementById('homePreviousMonth').addEventListener('click',() => changeHomeCalendarMonth(-1));
document.getElementById('homeNextMonth').addEventListener('click',() => changeHomeCalendarMonth(1));
document.getElementById('homeCalendarToday').addEventListener('click',returnHomeCalendarToday);
document.getElementById('homeCalendarGrid').addEventListener('click',event => {
  const button = event.target.closest('[data-calendar-date]');
  if(button) selectHomeCalendarDate(button.dataset.calendarDate);
});
document.getElementById('addDateTodo').addEventListener('click',() => openTodoFromCalendar(true));
document.getElementById('viewDateTodos').addEventListener('click',() => openTodoFromCalendar(false));
window.addEventListener('hashchange',() => openView(location.hash.slice(1) || 'home',false));

(async function init(){
  await WorkbenchStorage.load([WORKBENCH_THEME_KEY]);
  try{
    const savedTheme = localStorage.getItem(WORKBENCH_THEME_KEY);
    if(THEMES[savedTheme]) currentTheme = savedTheme;
  }catch(error){}
  buildNavigation();
  applyTheme(currentTheme,false);
  document.getElementById('todayLabel').textContent = new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'long',day:'numeric',weekday:'long'}).format(new Date());
  renderHomeCalendar();
  openView(location.hash.slice(1) || 'home',false);
  const preload = () => MODULES.filter(module => module.src).forEach(module => ensureFrame(module.id));
  WorkbenchStorage.subscribe(WORKBENCH_THEME_KEY,event => {
    if(event.source === 'remote' && THEMES[event.value]) applyTheme(event.value,false);
  });
  if('requestIdleCallback' in window) requestIdleCallback(preload,{timeout:800});
  else setTimeout(preload,150);
})();
