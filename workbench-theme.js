(() => {
  const params = new URLSearchParams(location.search);
  const embedded = params.get('workbench') === '1';
  if(!embedded) return;

  const validThemes = ['stardew','chiikawa'];
  let theme = validThemes.includes(params.get('theme')) ? params.get('theme') : 'stardew';
  document.documentElement.classList.add('workbench-embedded');

  function applyTheme(nextTheme){
    if(!validThemes.includes(nextTheme)) return;
    theme = nextTheme;
    document.documentElement.dataset.workbenchTheme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if(meta) meta.content = theme === 'stardew' ? '#eee3c6' : '#fff5f3';
    const diaryCover = document.querySelector('.diary-page .cover-photo img');
    if(diaryCover) diaryCover.src = theme === 'stardew' ? 'assets/workbench/stardew-hero.jpg' : 'assets/chiikawa-cover.jpg';
  }
  function postSummary(){
    let message = null;
    if(typeof state !== 'undefined' && typeof currentLedger === 'function' && document.getElementById('addAmount')){
      const now = new Date();
      const month = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}`;
      const transactions = state.transactions.filter(transaction => transaction.ledgerId === state.currentLedgerId && transaction.date.startsWith(month));
      const income = transactions.filter(transaction => transaction.type === 'income').reduce((sum,transaction) => sum + transaction.amount,0);
      const expense = transactions.filter(transaction => transaction.type === 'expense').reduce((sum,transaction) => sum + transaction.amount,0);
      message = {module:'ledger',summary:{ledgerName:currentLedger().name,income,expense,balance:income-expense,transactionCount:transactions.length}};
    }else if(typeof tasks !== 'undefined' && typeof tasksForDate === 'function' && document.getElementById('board')){
      const dayTasks = tasksForDate(currentDate);
      const completed = dayTasks.filter(task => isTaskCompletedOnDate(task,currentDate)).length;
      const total = dayTasks.length;
      const days = typeof calendarSummary === 'function' ? calendarSummary() : {};
      message = {module:'todo',summary:{pending:total-completed,completed,total,percent:total ? Math.round(completed/total*100) : 0,days}};
    }
    if(message) window.parent.postMessage({type:'workbench:summary',...message},'*');
  }

  window.WorkbenchBridge = {applyTheme,postSummary,embedded:true};
  window.addEventListener('message',event => {
    if(event.source !== window.parent || !event.data) return;
    if(event.data.type === 'workbench:theme') applyTheme(event.data.theme);
    if(event.data.type === 'workbench:summary-request') postSummary();
  });
  applyTheme(theme);
  document.addEventListener('DOMContentLoaded',postSummary,{once:true});
})();
