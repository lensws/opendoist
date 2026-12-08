const $=s=>document.querySelector(s);
const busyStates=['queued','checking','building','backup','installing'];
const labels={queued:'Запрос передан серверу…',checking:'Проверяем выпуск…',building:'Собираем новую версию…',backup:'Создаём резервную копию…',installing:'Устанавливаем обновление…',success:'Обновление установлено.',failed:'Обновление не выполнено. Проверьте журнал сервиса на сервере и повторите попытку.',rolled_back:'Обновление не запустилось. Возвращена предыдущая версия приложения.',rollback_failed:'Не удалось запустить обновление или вернуть прежнюю версию. Требуется проверка сервера.'};
export function initUpdates({api}) {
  let snapshot, working=false, polling, requested=false;
  function draw(data){
    snapshot=data;
    $('#update-current').textContent=data.current;
    $('#update-latest').textContent=data.latest?.version || (data.checkedAt && !data.error ? 'Стабильных выпусков пока нет' : 'Ещё не проверяли');
    $('#update-checked').textContent=data.checkedAt ? new Date(data.checkedAt).toLocaleString('ru') : '—';
    $('#update-auto').checked=data.autoCheck;
    $('#update-error').textContent=data.error || '';
    $('#update-notes').hidden=!data.latest;
    if(data.latest)$('#update-notes').href=data.latest.url;
    const busy=busyStates.includes(data.agent.state);
    $('#update-install').disabled=working || busy || !data.available || !data.agent.available || !!data.error;
    $('#update-check').disabled=working || busy;
    $('#update-capability').hidden=data.agent.available;
    $('#update-state').textContent=labels[data.agent.state] || (data.available ? 'Доступно обновление.' : data.checkedAt && !data.error && data.latest ? 'Установлена актуальная версия.' : '');
    $('#update-reload').hidden=!(data.agent.state==='success' && data.agent.tag===`v${data.current}`);
    $('#settings-open').classList.toggle('has-update',data.available);
    $('#settings-open').title=data.available ? `Доступно обновление ${data.latest.version}` : '';
    if(busy){requested=true;startPolling();}else {requested=false;clearInterval(polling);polling=null;}
  }
  async function refresh(){draw(await api('/updates'));}
  function startPolling(){if(polling)return;polling=setInterval(()=>refresh().catch(()=>{if(requested)$('#update-state').textContent='Приложение перезапускается. Ожидаем ответ сервера…';}),3000);}
  async function action(work){if(working)return;working=true;$('#update-check').disabled=true;$('#update-install').disabled=true;$('#update-error').textContent='';try{draw(await work());}catch(e){$('#update-error').textContent=e.message;}finally{working=false;if(snapshot){$('#update-install').disabled=!snapshot.available || !snapshot.agent.available || !!snapshot.error || busyStates.includes(snapshot.agent.state);$('#update-check').disabled=busyStates.includes(snapshot.agent.state);}}}
  $('#update-check').onclick=()=>action(()=>api('/updates/check',{method:'POST',body:{}}));
  $('#update-auto').onchange=()=>action(()=>api('/updates',{method:'PATCH',body:{autoCheck:$('#update-auto').checked}}));
  $('#update-install').onclick=()=>{
    if(!snapshot?.available)return;
    if(!confirm(`Обновить OpenDoist до ${snapshot.latest.version}? Сервер создаст резервную копию. При перезапуске приложение ненадолго станет недоступно.`))return;
    action(()=>api('/updates/install',{method:'POST',body:{tag:snapshot.latest.tag}}));
  };
  $('#update-reload').onclick=()=>location.reload();
  $('#settings-dialog').addEventListener('settings-section',event=>{if(event.detail==='updates')refresh().catch(e=>{$('#update-error').textContent=e.message;});});
  return {refresh};
}
