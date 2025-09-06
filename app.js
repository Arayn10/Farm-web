// Simple IndexedDB wrapper for storing workers, attendance, payments
const DB_NAME = 'farm_attendance_db';
const DB_VERSION = 1;
let db;

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const idb = e.target.result;
      if (!idb.objectStoreNames.contains('workers')) {
        const ws = idb.createObjectStore('workers', { keyPath: 'id', autoIncrement: true });
        ws.createIndex('name', 'name', { unique: false });
      }
      if (!idb.objectStoreNames.contains('attendance')) {
        const as = idb.createObjectStore('attendance', { keyPath: 'id', autoIncrement: true });
        as.createIndex('by_date_worker', ['date','workerId'], { unique: true });
        as.createIndex('by_worker', 'workerId', { unique: false });
      }
      if (!idb.objectStoreNames.contains('payments')) {
        const ps = idb.createObjectStore('payments', { keyPath: 'id', autoIncrement: true });
        ps.createIndex('by_worker', 'workerId', { unique: false });
      }
    };
    req.onsuccess = (e) => { db = e.target.result; resolve(db); };
    req.onerror = (e) => reject(e.target.error);
  });
}

async function addWorker(name, wage){
  const tx = db.transaction('workers','readwrite');
  const store = tx.objectStore('workers');
  store.add({ name, wage: Number(wage) });
  return new Promise((res,rej)=>{ tx.oncomplete=()=>res(); tx.onerror=()=>rej(tx.error); });
}

function getAllWorkers(){
  return new Promise((resolve, reject) => {
    const tx = db.transaction('workers','readonly');
    const store = tx.objectStore('workers');
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

function clearAll(){
  return new Promise((resolve,reject)=>{
    const tx = db.transaction(['workers','attendance','payments'],'readwrite');
    tx.objectStore('workers').clear();
    tx.objectStore('attendance').clear();
    tx.objectStore('payments').clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function setAttendance(workerId, date, status){
  return new Promise((resolve,reject)=>{
    const tx = db.transaction('attendance','readwrite');
    const store = tx.objectStore('attendance');
    const idxReq = store.index('by_date_worker').get([date, workerId]);
    idxReq.onsuccess = () => {
      const existing = idxReq.result;
      if (existing) {
        existing.status = status;
        store.put(existing);
      } else {
        store.add({ workerId, date, status });
      }
      tx.oncomplete = () => resolve();
    };
    idxReq.onerror = () => reject(idxReq.error);
  });
}

function getAttendanceForDate(date){
  return new Promise((resolve,reject)=>{
    const tx = db.transaction('attendance','readonly');
    const store = tx.objectStore('attendance');
    const idx = store.index('by_date_worker');
    const range = IDBKeyRange.bound([date, -Infinity], [date, Infinity]);
    const req = idx.openCursor(range);
    const map = {};
    req.onsuccess = (e) => {
      const cur = e.target.result;
      if (!cur) { resolve(map); return; }
      map[cur.value.workerId] = cur.value;
      cur.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

function addPayment(workerId, date, amount, note){
  return new Promise((resolve,reject)=>{
    const tx = db.transaction('payments','readwrite');
    const store = tx.objectStore('payments');
    store.add({ workerId, date, amount: Number(amount), note: note || '' });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function getPaymentsForWorker(workerId){
  return new Promise((resolve,reject)=>{
    const tx = db.transaction('payments','readonly');
    const store = tx.objectStore('payments');
    const idx = store.index('by_worker');
    const req = idx.getAll(IDBKeyRange.only(workerId));
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function renderWorkers(date){
  const list = document.getElementById('workers-list');
  list.innerHTML = '';
  const workers = await getAllWorkers();
  const attendance = await getAttendanceForDate(date);
  workers.sort((a,b)=>a.name.localeCompare(b.name));
  
  if (workers.length === 0) {
    list.innerHTML = `
      <div class="empty-state">
        <i class="fas fa-users fa-3x"></i>
        <p>No workers added yet</p>
        <button id="empty-add-worker"><i class="fas fa-plus"></i> Add Your First Worker</button>
      </div>
    `;
    document.getElementById('empty-add-worker').addEventListener('click', () => {
      document.getElementById('worker-form').classList.remove('hidden');
    });
    return;
  }
  
  workers.forEach(w => {
    const row = document.createElement('div');
    const status = attendance[w.id] ? attendance[w.id].status.toLowerCase() : '';
    row.className = 'worker ' + status;
    
    // Get status icon based on attendance
    let statusIcon = '';
    if (status === 'present') {
      statusIcon = '<i class="fas fa-circle status-icon present-icon"></i>';
    } else if (status === 'half') {
      statusIcon = '<i class="fas fa-adjust status-icon half-icon"></i>';
    } else if (status === 'absent') {
      statusIcon = '<i class="fas fa-times-circle status-icon absent-icon"></i>';
    }
    
    row.innerHTML = `
      <div class="worker-info">
        ${statusIcon}
        <div class="name">${w.name}</div>
        <div class="wage">₹${Number(w.wage).toFixed(0)}/day</div>
      </div>
      <div class="actions">
        <select data-id="${w.id}" class="status-select">
          <option value="ABSENT">Absent</option>
          <option value="HALF">Half Day</option>
          <option value="PRESENT">Present</option>
        </select>
        <div class="payment-group">
          <input placeholder="Payment amount" type="number" data-id="${w.id}" class="pay-input" inputmode="numeric" pattern="[0-9]*" />
          <button data-id="${w.id}" class="pay-btn"><i class="fas fa-rupee-sign"></i> Pay</button>
        </div>
      </div>
    `;
    list.appendChild(row);
    const sel = row.querySelector('.status-select');
    if (attendance[w.id]) sel.value = attendance[w.id].status;
    sel.addEventListener('change', async (e)=>{
      await setAttendance(w.id, date, e.target.value);
      row.className = 'worker ' + e.target.value.toLowerCase();
      
      // Update status icon when status changes
      const workerInfo = row.querySelector('.worker-info');
      const oldIcon = workerInfo.querySelector('.status-icon');
      if (oldIcon) oldIcon.remove();
      
      let newIcon;
      if (e.target.value === 'PRESENT') {
        newIcon = '<i class="fas fa-circle status-icon present-icon"></i>';
      } else if (e.target.value === 'HALF') {
        newIcon = '<i class="fas fa-adjust status-icon half-icon"></i>';
      } else {
        newIcon = '<i class="fas fa-times-circle status-icon absent-icon"></i>';
      }
      
      workerInfo.insertAdjacentHTML('afterbegin', newIcon);
    });
    const payBtn = row.querySelector('.pay-btn');
    payBtn.addEventListener('click', async ()=>{
      const input = row.querySelector('.pay-input');
      const val = Number(input.value);
      if (val > 0) {
        await addPayment(w.id, date, val, '');
        input.value='';
        
        // Show success notification instead of alert
        const notification = document.createElement('div');
        notification.className = 'notification success';
        notification.innerHTML = `<i class="fas fa-check-circle"></i> Payment of ₹${val} recorded`;
        document.body.appendChild(notification);
        
        setTimeout(() => {
          notification.classList.add('show');
        }, 10);
        
        setTimeout(() => {
          notification.classList.remove('show');
          setTimeout(() => notification.remove(), 300);
        }, 3000);
      }
    });
  });
}

function exportCsv(dateRange='all') {
  getAllWorkers().then(async workers => {
    let csv = 'WorkerId,Name,TotalPaid\n';
    for (const w of workers) {
      const payments = await getPaymentsForWorker(w.id);
      const total = payments.reduce((s,p)=>s+p.amount,0);
      csv += `${w.id},"${w.name}",${total}\n`;
    }
    const blob = new Blob([csv], {type:'text/csv'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `farm_report.csv`; a.click();
    URL.revokeObjectURL(url);
  });
}

document.addEventListener('DOMContentLoaded', async ()=>{
  await openDb();
  const todayIso = new Date().toISOString().slice(0,10);
  const dateInput = document.getElementById('current-date');
  dateInput.value = todayIso;
  await renderWorkers(dateInput.value);

  dateInput.addEventListener('change', ()=> renderWorkers(dateInput.value));

  document.getElementById('new-worker-btn').addEventListener('click', ()=>{
    document.getElementById('worker-form').classList.remove('hidden');
  });
  document.getElementById('cancel-worker').addEventListener('click', ()=>{
    document.getElementById('worker-form').classList.add('hidden');
  });
  document.getElementById('save-worker').addEventListener('click', async ()=>{
    const name = document.getElementById('w-name').value.trim();
    const wage = document.getElementById('w-wage').value.trim() || '0';
    if (name) {
      await addWorker(name, wage);
      document.getElementById('worker-form').classList.add('hidden');
      document.getElementById('w-name').value=''; document.getElementById('w-wage').value='';
      await renderWorkers(document.getElementById('current-date').value);
    }
  });

  document.getElementById('add-sample').addEventListener('click', async ()=>{
    const sample = [
      ['Ram',500],['Shyam',480],['Mohan',450],['Sita',520],['Geeta',470]
    ];
    for (const s of sample) await addWorker(s[0], s[1]);
    await renderWorkers(document.getElementById('current-date').value);
  });

  document.getElementById('export-csv').addEventListener('click', ()=> exportCsv());
  document.getElementById('clear-all').addEventListener('click', async ()=>{
    if (confirm('Delete ALL local data?')){
      await clearAll();
      await renderWorkers(document.getElementById('current-date').value);
    }
  });

  if ('serviceWorker' in navigator) {
    // Register service worker
navigator.serviceWorker.register('service-worker.js')
  .then(() => console.log('Service Worker registered successfully'))
  .catch((error) => console.error('Service Worker registration failed:', error));

// PWA installation
let deferredPrompt;
const installButton = document.getElementById('install-button');

// Listen for the beforeinstallprompt event
window.addEventListener('beforeinstallprompt', (e) => {
  // Prevent Chrome 67 and earlier from automatically showing the prompt
  e.preventDefault();
  // Stash the event so it can be triggered later
  deferredPrompt = e;
  // Show the install button
  installButton.style.display = 'flex';
});

// Installation button click handler
installButton.addEventListener('click', async () => {
  if (!deferredPrompt) return;
  
  // Show the installation prompt
  deferredPrompt.prompt();
  
  // Wait for the user to respond to the prompt
  const { outcome } = await deferredPrompt.userChoice;
  console.log(`User response to the install prompt: ${outcome}`);
  
  // We no longer need the prompt. Clear it up
  deferredPrompt = null;
  
  // Hide the install button
  installButton.style.display = 'none';
});

// Listen for the appinstalled event
window.addEventListener('appinstalled', (e) => {
  console.log('App was installed', e);
  
  // Show success notification
  const notification = document.createElement('div');
  notification.className = 'notification success';
  notification.innerHTML = `<i class="fas fa-check-circle"></i> App installed successfully!`;
  document.body.appendChild(notification);
  
  setTimeout(() => {
    notification.classList.add('show');
  }, 10);
  
  setTimeout(() => {
    notification.classList.remove('show');
    setTimeout(() => notification.remove(), 300);
  }, 3000);
});
  }
});
