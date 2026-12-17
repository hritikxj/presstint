// ---- Settings: change these for each app ----
const SUPPORT = {
  appName: "CMYK Converter",
  upiId: "hritikjas@ybl",                               // where UPI tips go (visible to everyone)
  payeeName: "Hritik Jasnani",                          // name sent to the UPI app
  note: "", // Optional payment note override. Defaults to the tool name plus "coffee".
  cardUrl: "https://www.buymeacoffee.com/hritikjasnani",// Buy Me a Coffee page
  amounts: [50, 100, 200]                               // preset amounts in rupees (three works best)
};
const byId = id => document.getElementById(id);
// Tips: UPI for supporters in India, a card page for everyone else.
const supportAppName = SUPPORT.appName.trim();
const upi = {id:SUPPORT.upiId,name:SUPPORT.payeeName,
  note:SUPPORT.note.trim() || (supportAppName ? supportAppName + " coffee" : "Coffee")};
const upiLink = "upi://pay?pa="+upi.id+"&pn="+encodeURIComponent(upi.name)+"&cu=INR&tn="+encodeURIComponent(upi.note);
// Builds a QR code (byte mode, error-correction level M, versions 1 to 6) as a grid of
// true/false modules. Written out here so the page needs nothing from another site.
function qrMatrix(text) {
  const bytes = Array.from(new TextEncoder().encode(text));
  // Per version: total codewords, error-correction codewords per block, number of blocks.
  const specs = [[26,10,1],[44,16,1],[70,26,1],[100,18,2],[134,24,2],[172,16,4]];
  const version = specs.findIndex(([total,ecc,count]) => bytes.length+2 <= total-ecc*count)+1;
  if (!version) throw new Error("Too much text for the QR code.");
  const [total,eccLength,blockCount] = specs[version-1];
  const dataLength = total-eccLength*blockCount;
  const bits = [];
  const push = (value,length) => {
    for (let i = length-1; i >= 0; i--) bits.push((value>>>i)&1);
  };
  push(4,4);
  push(bytes.length,8);
  for (const byte of bytes) push(byte,8);
  push(0,Math.min(4,dataLength*8-bits.length));
  while (bits.length%8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i,i+8).join(""),2));
  for (let pad = 0xec; data.length < dataLength; pad ^= 0xec^0x11) data.push(pad);
  // Reed-Solomon error correction over GF(256).
  const multiply = (x,y) => {
    let z = 0;
    for (let i = 7; i >= 0; i--) {
      z = (z<<1)^((z>>>7)*0x11d);
      z ^= ((y>>>i)&1)*x;
    }
    return z;
  };
  const divisor = Array(eccLength).fill(0);
  divisor[eccLength-1] = 1;
  for (let i = 0, root = 1; i < eccLength; i++, root = multiply(root,2)) {
    for (let j = 0; j < eccLength; j++) {
      divisor[j] = multiply(divisor[j],root);
      if (j+1 < eccLength) divisor[j] ^= divisor[j+1];
    }
  }
  const blockLength = dataLength/blockCount;
  const blocks = [];
  for (let b = 0; b < blockCount; b++) {
    const part = data.slice(b*blockLength,(b+1)*blockLength);
    const remainder = Array(eccLength).fill(0);
    for (const value of part) {
      const factor = value^remainder.shift();
      remainder.push(0);
      divisor.forEach((coefficient,i) => {remainder[i] ^= multiply(coefficient,factor);});
    }
    blocks.push({part,remainder});
  }
  const codewords = [];
  for (let i = 0; i < blockLength; i++) for (const block of blocks) codewords.push(block.part[i]);
  for (let i = 0; i < eccLength; i++) for (const block of blocks) codewords.push(block.remainder[i]);
  const size = 17+4*version;
  const modules = Array.from({length:size},() => Array(size).fill(false));
  const fixed = Array.from({length:size},() => Array(size).fill(false));
  const set = (x,y,dark) => {
    modules[y][x] = dark;
    fixed[y][x] = true;
  };
  for (let i = 0; i < size; i++) {
    set(6,i,i%2 === 0);
    set(i,6,i%2 === 0);
  }
  for (const [cx,cy] of [[3,3],[size-4,3],[3,size-4]]) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx+dx;
        const y = cy+dy;
        if (x < 0 || y < 0 || x >= size || y >= size) continue;
        const ring = Math.max(Math.abs(dx),Math.abs(dy));
        set(x,y,ring !== 2 && ring !== 4);
      }
    }
  }
  if (version > 1) {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) set(size-7+dx,size-7+dy,Math.max(Math.abs(dx),Math.abs(dy)) !== 1);
    }
  }
  const drawFormat = mask => {
    let remainder = mask;
    for (let i = 0; i < 10; i++) remainder = (remainder<<1)^((remainder>>>9)*0x537);
    const value = (mask<<10|remainder)^0x5412;
    const bit = i => ((value>>>i)&1) === 1;
    for (let i = 0; i <= 5; i++) set(8,i,bit(i));
    set(8,7,bit(6));
    set(8,8,bit(7));
    set(7,8,bit(8));
    for (let i = 9; i < 15; i++) set(14-i,8,bit(i));
    for (let i = 0; i < 8; i++) set(size-1-i,8,bit(i));
    for (let i = 8; i < 15; i++) set(8,size-15+i,bit(i));
    set(8,size-8,true);
  };
  drawFormat(0);
  let index = 0;
  for (let right = size-1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      for (let j = 0; j < 2; j++) {
        const x = right-j;
        const y = ((right+1)&2) === 0 ? size-1-step : step;
        if (fixed[y][x] || index >= codewords.length*8) continue;
        modules[y][x] = ((codewords[index>>>3]>>>(7-(index&7)))&1) === 1;
        index++;
      }
    }
  }
  const masks = [(x,y) => (x+y)%2 === 0,(x,y) => y%2 === 0,(x,y) => x%3 === 0,(x,y) => (x+y)%3 === 0,
    (x,y) => (Math.floor(x/3)+Math.floor(y/2))%2 === 0,(x,y) => x*y%2+x*y%3 === 0,
    (x,y) => (x*y%2+x*y%3)%2 === 0,(x,y) => ((x+y)%2+x*y%3)%2 === 0];
  // Lower is better: long runs, 2x2 blocks and an uneven dark share all make a code harder to scan.
  const penalty = grid => {
    let score = 0;
    let dark = 0;
    for (let a = 0; a < size; a++) {
      for (const line of [grid[a],grid.map(row => row[a])]) {
        let run = 1;
        for (let b = 1; b <= size; b++) {
          if (b < size && line[b] === line[b-1]) run++;
          else {
            if (run >= 5) score += run-2;
            run = 1;
          }
        }
      }
      for (let b = 0; b < size; b++) {
        if (grid[a][b]) dark++;
        if (a && b && grid[a][b] === grid[a-1][b] && grid[a][b] === grid[a][b-1] && grid[a][b] === grid[a-1][b-1]) score += 3;
      }
    }
    return score+10*Math.floor(Math.abs(dark*100/(size*size)-50)/5);
  };
  const plain = modules.map(row => row.slice());
  let best;
  for (let mask = 0; mask < 8; mask++) {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) modules[y][x] = fixed[y][x] ? plain[y][x] : plain[y][x] !== masks[mask](x,y);
    }
    drawFormat(mask);
    const score = penalty(modules);
    if (!best || score < best.score) best = {score,grid:modules.map(row => row.slice())};
  }
  return best.grid;
}
function qrSvg(grid) {
  const margin = 4;
  const side = grid.length+2*margin;
  let path = "";
  grid.forEach((row,y) => row.forEach((dark,x) => {
    if (dark) path += "M"+(x+margin)+" "+(y+margin)+"h1v1h-1z";
  }));
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+side+" "+side+'" shape-rendering="crispEdges"><rect width="'+side+'" height="'+side+'" fill="#fff"/><path d="'+path+'" fill="#000"/></svg>';
}
const supportDialog = byId("support-dialog");
// The chosen preset, in rupees; empty means the payer types the amount in their own app.
// Start with the supplied ₹100 preset when available.
let tipAmount = SUPPORT.amounts.includes(100) ? "100" : "";
function renderUpi() {
  const link = upiLink+(tipAmount ? "&am="+tipAmount : "");
  byId("upi-qr").innerHTML = qrSvg(qrMatrix(link));
  byId("upi-qr").setAttribute("aria-label","QR code to pay "+upi.id+" by UPI"+(tipAmount ? ", ₹"+tipAmount : ""));
  byId("upi-how").textContent = tipAmount ? "Scan to pay ₹"+tipAmount+" with UPI" : "Scan with your UPI app";
  byId("upi-open").href = link;
  byId("upi-open").textContent = tipAmount ? "Pay ₹"+tipAmount+" with UPI" : "Pay with UPI";
  // Android shows its own list of installed UPI apps. iPhones don't, so there each app link
  // opens that app directly.
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent);
  supportDialog.querySelector(".app-links").hidden = !apple;
  for (const app of supportDialog.querySelectorAll(".app-links a")) {
    if (apple && app.dataset.scheme) app.href = link.replace("upi://pay",app.dataset.scheme);
    else app.removeAttribute("href");
  }
  for (const button of byId("tip-amounts").children) {
    button.setAttribute("aria-pressed",String(button.dataset.amount === tipAmount));
  }
}
byId("tip-amounts").addEventListener("click",event => {
  const button = event.target.closest("button");
  if (!button) return;
  // Tapping the selected amount again clears it, leaving the amount open.
  tipAmount = button.dataset.amount === tipAmount ? "" : button.dataset.amount;
  renderUpi();
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
    byId("upi-qr").animate([{boxShadow:"0 0 0 3px var(--soft-line)"},{boxShadow:"0 0 0 0 transparent"}],350);
  }
});
// Start on the method the visitor can most likely use: UPI in India, card elsewhere.
const likelyInIndia = /^Asia\/(Kolkata|Calcutta)$/.test(Intl.DateTimeFormat().resolvedOptions().timeZone ?? "") ||
  /-IN$/i.test(navigator.language ?? "");
let payMethod;
// Let the panel settle to its natural size, even after a rapid switch.
let resizeMotion;
function resizeSupport(change) {
  const start = supportDialog.offsetHeight;
  resizeMotion?.cancel();
  change();
  const end = supportDialog.offsetHeight;
  if (!start || start === end || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  resizeMotion = supportDialog.animate(
    [{height:start+"px",overflow:"hidden"},{height:end+"px",overflow:"hidden"}],
    {duration:240,easing:"cubic-bezier(.2,.8,.25,1)"}
  );
}
function showPay(method) {
  payMethod = method;
  for (const name of ["upi","card"]) {
    byId("pane-"+name).hidden = name !== method;
    byId("tab-"+name).setAttribute("aria-pressed",String(name === method));
  }
}
byId("tab-upi").addEventListener("click",() => resizeSupport(() => showPay("upi")));
byId("tab-card").addEventListener("click",() => resizeSupport(() => showPay("card")));
// The UPI ID (and, on a phone, the QR code) are fallbacks, kept one tap away.
byId("upi-more").addEventListener("click",() => resizeSupport(() => {
  const open = byId("upi-id-row").hidden;
  byId("upi-id-row").hidden = !open;
  supportDialog.classList.toggle("show-more",open);
  byId("upi-more").setAttribute("aria-expanded",String(open));
  byId("upi-more").textContent = open ? "Hide other ways" : "Other ways to pay by UPI";
}));
function openSupport() {
  renderUpi();
  if (!payMethod) showPay(likelyInIndia ? "upi" : "card");
  byId("upi-id").textContent = upi.id;
  // On a phone the visitor can't scan their own screen, so the main action is a button that
  // hands the payment straight to a UPI app. A upi: link does nothing on a computer.
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const phone = apple || /Android/.test(navigator.userAgent);
  supportDialog.classList.toggle("on-phone",phone);
  byId("upi-how").hidden = phone;
  supportDialog.showModal();
  supportDialog.scrollTop = 0;
}
supportDialog.addEventListener("close",() => resizeMotion?.cancel());
byId("tip-link").addEventListener("click",openSupport);
byId("support-close").addEventListener("click",() => supportDialog.close());
// Clicking the dimmed area around the panel closes it.
supportDialog.addEventListener("click",event => {
  if (event.target !== supportDialog) return;
  const box = supportDialog.getBoundingClientRect();
  if (event.clientX < box.left || event.clientX > box.right ||
      event.clientY < box.top || event.clientY > box.bottom) supportDialog.close();
});
let copyReset;
byId("upi-copy").addEventListener("click",async () => {
  const button = byId("upi-copy");
  try {
    await navigator.clipboard.writeText(upi.id);
    button.dataset.copied = "";
    button.textContent = "✓ Copied";
  } catch {
    // Clipboard access can be refused; select the ID so it can be copied by hand.
    getSelection().selectAllChildren(byId("upi-id"));
    button.textContent = /Mac/.test(navigator.platform) ? "Press ⌘C" : "Copy manually";
  }
  clearTimeout(copyReset);
  copyReset = setTimeout(() => {delete button.dataset.copied; button.textContent = "Copy";},1800);
});
// Apply the settings to the markup.
supportDialog.querySelector("[data-support=title]").textContent = "Buy me a coffee";
supportDialog.querySelector("[data-support=app]").textContent = supportAppName || "this project";
supportDialog.querySelector(".bmc").href = SUPPORT.cardUrl;
[...byId("tip-amounts").children].forEach((button,i) => {
  if (SUPPORT.amounts[i] === undefined) return button.remove();
  button.dataset.amount = String(SUPPORT.amounts[i]);
  button.textContent = "₹"+SUPPORT.amounts[i];
});
