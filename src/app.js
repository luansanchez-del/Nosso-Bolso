import { initializeApp } from "firebase/app";
import {
  initializeAuth, indexedDBLocalPersistence, browserLocalPersistence,
  signInWithEmailAndPassword, createUserWithEmailAndPassword, sendPasswordResetEmail,
  onAuthStateChanged, signOut,
} from "firebase/auth";
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, onSnapshot, addDoc, updateDoc, deleteDoc, getDoc, getDocs, setDoc, writeBatch,
  arrayUnion, arrayRemove,
} from "firebase/firestore";
import { firebaseConfig } from "./firebase-config.js";
import { contasIniciais, entradasIniciais } from "./seed.js";

const app = initializeApp(firebaseConfig);
const auth = initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence] });
const db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });

const CATEGORIAS = ["Carro", "Casa", "Dívidas e empréstimos", "Cartões e lojas", "Pensões", "Impostos", "Saúde", "Pets", "Mercado", "Outros"];
const MESES_NOME = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

const state = {
  user: null,
  contas: [],
  entradas: [],
  mes: mesDeHoje(),
  aba: "contas",
  unsub: [],
};

const $ = (s) => document.querySelector(s);
const brl = (n) => (n || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

function mesDeHoje() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
function hojeISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function somaMes(mes, n) {
  let [y, m] = mes.split("-").map(Number);
  m += n;
  while (m > 12) { m -= 12; y++; }
  while (m < 1) { m += 12; y--; }
  return `${y}-${String(m).padStart(2, "0")}`;
}
function nomeMes(mes) {
  const [y, m] = mes.split("-");
  return `${MESES_NOME[Number(m) - 1]}/${y.slice(2)}`;
}
function diasEntre(a, b) {
  return Math.round((new Date(b + "T12:00") - new Date(a + "T12:00")) / 86400000);
}
function quem() {
  const e = state.user?.email || "";
  return e.split("@")[0];
}
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function valorPagoDe(c) {
  return c.valorPago ?? c.previsto ?? 0;
}
function situacao(c) {
  if (c.pago) return { cls: "pago", txt: "Pago" + (c.pagoPor ? ` · ${c.pagoPor}` : "") };
  const d = diasEntre(hojeISO(), c.venc);
  if (d < 0) return { cls: "atrasado", txt: `Atrasado ${-d} dia${d === -1 ? "" : "s"}` };
  if (d === 0) return { cls: "breve", txt: "Vence hoje" };
  if (d <= 5) return { cls: "breve", txt: `Vence em ${d} dia${d === 1 ? "" : "s"}` };
  return { cls: "avencer", txt: "A vencer" };
}

/* ---------- Login ---------- */

let modoCriar = false;
function ajustarModoLogin() {
  $("#login-confirma").hidden = !modoCriar;
  $("#login-confirma").required = modoCriar;
  $("#btn-entrar").textContent = modoCriar ? "Criar conta" : "Entrar";
  $("#btn-trocar-modo").textContent = modoCriar ? "Já tenho conta. Entrar" : "Não tenho conta. Criar conta";
  $("#btn-esqueci").hidden = modoCriar;
  $("#login-senha").autocomplete = modoCriar ? "new-password" : "current-password";
  $("#login-msg").textContent = "";
}
$("#btn-trocar-modo").addEventListener("click", () => { modoCriar = !modoCriar; ajustarModoLogin(); });

const ERROS_AUTH = {
  "auth/email-already-in-use": "Esse e-mail já tem conta. Toque em \"Entrar\".",
  "auth/invalid-email": "E-mail inválido.",
  "auth/weak-password": "A senha precisa ter pelo menos 6 caracteres.",
  "auth/invalid-credential": "E-mail ou senha incorretos.",
  "auth/wrong-password": "E-mail ou senha incorretos.",
  "auth/user-not-found": "Não existe conta com esse e-mail. Toque em \"Criar conta\".",
  "auth/too-many-requests": "Muitas tentativas. Espere alguns minutos.",
  "auth/network-request-failed": "Sem internet. Confira a conexão.",
};

$("#form-login").addEventListener("submit", async (e) => {
  e.preventDefault();
  const msg = $("#login-msg");
  const email = $("#login-email").value.trim().toLowerCase();
  const senha = $("#login-senha").value;
  try {
    if (modoCriar) {
      if (senha !== $("#login-confirma").value) { msg.textContent = "As senhas não são iguais."; return; }
      msg.textContent = "Criando conta…";
      await createUserWithEmailAndPassword(auth, email, senha);
    } else {
      msg.textContent = "Entrando…";
      await signInWithEmailAndPassword(auth, email, senha);
    }
    msg.textContent = "";
  } catch (err) {
    msg.textContent = ERROS_AUTH[err.code] || "Não deu certo (" + err.code + "). Tente de novo.";
  }
});

$("#btn-esqueci").addEventListener("click", async () => {
  const email = $("#login-email").value.trim().toLowerCase();
  const msg = $("#login-msg");
  if (!email) { msg.textContent = "Digite seu e-mail acima e toque de novo em \"Esqueci a senha\"."; return; }
  try {
    await sendPasswordResetEmail(auth, email);
    msg.textContent = "Enviamos um e-mail para trocar a senha. Veja também o spam.";
  } catch (err) {
    msg.textContent = ERROS_AUTH[err.code] || "Não deu certo (" + err.code + ").";
  }
});

$("#btn-sair").addEventListener("click", () => signOut(auth));

onAuthStateChanged(auth, (user) => entrar(user));

/* ---------- Casa (cada conta tem a sua; convidados entram na casa de quem convidou) ---------- */

state.casa = null;      // id da casa aberta
state.membros = [];
const C = (nome) => collection(db, "casas", state.casa, nome);
const D = (nome, id) => doc(db, "casas", state.casa, nome, id);

async function descobrirCasa(user, email) {
  const perfilRef = doc(db, "usuarios", user.uid);
  // 1) convite pendente para este e-mail? entra na casa de quem convidou
  try {
    const conv = await getDoc(doc(db, "convites", email));
    if (conv.exists()) {
      const casa = conv.data().casa;
      await setDoc(perfilRef, { casa, email });
      await deleteDoc(doc(db, "convites", email));
      return { casa, nova: false };
    }
  } catch (err) { console.warn("convite", err); }
  // 2) já tem casa?
  const perfil = await getDoc(perfilRef);
  if (perfil.exists() && perfil.data().casa) {
    try {
      const c = await getDoc(doc(db, "casas", perfil.data().casa));
      if (c.exists()) return { casa: perfil.data().casa, nova: false };
    } catch (err) { /* foi removido da casa: cria uma nova abaixo */ }
  }
  // 3) cria uma casa nova só desta pessoa
  const nova = doc(collection(db, "casas"));
  await setDoc(nova, { membros: [email], dono: email, criadaEm: new Date().toISOString() });
  await setDoc(perfilRef, { casa: nova.id, email });
  return { casa: nova.id, nova: true };
}

async function entrar(user) {
  state.unsub.forEach((u) => u());
  state.unsub = [];
  state.user = user;
  state.contas = [];
  state.entradas = [];
  $("#tela-login").hidden = !!user;
  $("#tela-app").hidden = !user;
  if (!user) { ajustarModoLogin(); return; }
  const email = (user.email || "").toLowerCase();
  $("#usuario").textContent = quem();
  let info;
  try {
    info = await descobrirCasa(user, email);
  } catch (err) {
    toast("Sem permissão no banco. Confira as regras do Firestore.");
    console.error(err);
    return;
  }
  state.casa = info.casa;
  if (info.nova) {
    try { await semearSePrimeira(); } catch (err) { console.warn("semente", err); }
  }
  state.unsub.push(onSnapshot(doc(db, "casas", state.casa), (snap) => {
    state.membros = snap.exists() ? (snap.data().membros || []) : [];
    if (!$("#folha-pessoas").hidden) renderPessoas();
  }, () => {}));
  state.unsub.push(onSnapshot(C("contas"), (snap) => {
    state.contas = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    render();
  }, (err) => toast("Erro ao ler as contas: " + err.code)));
  state.unsub.push(onSnapshot(C("entradas"), (snap) => {
    state.entradas = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    render();
  }, (err) => toast("Erro ao ler as entradas: " + err.code)));
  render();
}

// Só a primeiríssima casa criada no app recebe as contas da planilha.
// Quem criar conta depois começa com a casa vazia.
async function semearSePrimeira() {
  const ref = doc(db, "config", "app");
  const snap = await getDoc(ref);
  if (snap.exists()) return;
  const batch = writeBatch(db);
  for (const c of contasIniciais()) batch.set(doc(C("contas")), c);
  for (const en of entradasIniciais()) batch.set(doc(C("entradas")), en);
  batch.set(ref, { semeadoEm: new Date().toISOString(), casa: state.casa });
  await batch.commit();
}

/* ---------- Pessoas da casa ---------- */

$("#btn-pessoas").addEventListener("click", () => { renderPessoas(); $("#folha-pessoas").hidden = false; });
$("#btn-fechar-pessoas").addEventListener("click", () => { $("#folha-pessoas").hidden = true; });
$("#folha-pessoas").addEventListener("click", (e) => { if (e.target.id === "folha-pessoas") e.target.hidden = true; });

function renderPessoas() {
  const eu = (state.user?.email || "").toLowerCase();
  $("#lista-pessoas").innerHTML = state.membros.map((m) => `<li>
      <span>${esc(m)}${m === eu ? " <small>(você)</small>" : ""}</span>
      ${m === eu ? "" : `<button type="button" class="remover" data-email="${esc(m)}">Remover</button>`}
    </li>`).join("");
  $("#lista-pessoas").querySelectorAll(".remover").forEach((b) => b.addEventListener("click", async () => {
    if (!b.dataset.ok) { b.dataset.ok = "1"; b.textContent = "Confirmar"; return; }
    const em = b.dataset.email;
    await updateDoc(doc(db, "casas", state.casa), { membros: arrayRemove(em) });
    try { await deleteDoc(doc(db, "convites", em)); } catch (err) { /* sem convite pendente */ }
    toast(`${em} removido`);
  }));
}

$("#form-convite").addEventListener("submit", async (e) => {
  e.preventDefault();
  const em = $("#convite-email").value.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) return toast("Digite um e-mail válido.");
  if (state.membros.includes(em)) return toast("Essa pessoa já está na casa.");
  try {
    await updateDoc(doc(db, "casas", state.casa), { membros: arrayUnion(em) });
    await setDoc(doc(db, "convites", em), { casa: state.casa, por: quem(), em: new Date().toISOString() });
    $("#convite-email").value = "";
    toast(`Pronto! ${em} já pode entrar no app.`);
  } catch (err) {
    toast("Não foi possível convidar: " + (err.code || err.message));
  }
});

/* ---------- Navegação ---------- */

$("#mes-ant").addEventListener("click", () => { state.mes = somaMes(state.mes, -1); render(); });
$("#mes-prox").addEventListener("click", () => { state.mes = somaMes(state.mes, 1); render(); });
document.querySelectorAll(".aba").forEach((b) => b.addEventListener("click", () => {
  state.aba = b.dataset.aba;
  render();
}));

/* ---------- Render ---------- */

function render() {
  if (!state.user) return;
  const mes = state.mes;
  $("#mes-nome").textContent = nomeMes(mes);
  document.querySelectorAll(".aba").forEach((b) => b.classList.toggle("ativa", b.dataset.aba === state.aba));

  const contas = state.contas.filter((c) => c.mes === mes).sort((a, b) => a.venc.localeCompare(b.venc) || a.nome.localeCompare(b.nome));
  const entradas = state.entradas.filter((e) => e.mes === mes).sort((a, b) => a.fonte.localeCompare(b.fonte));

  const totEnt = entradas.reduce((s, e) => s + (e.previsto || 0), 0);
  const totDesp = contas.reduce((s, c) => s + (c.previsto || 0), 0);
  const falta = contas.filter((c) => !c.pago).reduce((s, c) => s + (c.previsto || 0), 0);
  const pago = contas.filter((c) => c.pago).reduce((s, c) => s + valorPagoDe(c), 0);
  const saldo = totEnt - totDesp;

  $("#r-entradas").textContent = brl(totEnt);
  $("#r-despesas").textContent = brl(totDesp);
  $("#r-saldo").textContent = brl(saldo);
  $("#r-saldo").classList.toggle("neg", saldo < 0);
  $("#r-falta").textContent = brl(falta);
  const pct = totDesp ? Math.min(100, Math.round((pago / totDesp) * 100)) : 0;
  $("#r-barra").style.width = pct + "%";
  $("#r-pct").textContent = `${pct}% das contas pagas`;

  const lista = $("#lista");
  $("#fab").hidden = state.aba === "resumo";

  if (state.aba === "contas") {
    if (!contas.length) {
      lista.innerHTML = vazioMes("contas");
      ligarCopiar();
      return;
    }
    lista.innerHTML = contas.map((c) => {
      const s = situacao(c);
      const [, , dd] = c.venc.split("-");
      return `<li class="item ${s.cls}" data-id="${c.id}">
        <button class="check" data-toggle="${c.id}" aria-label="${c.pago ? "Desmarcar pagamento" : "Marcar como pago"}">${c.pago ? "✓" : ""}</button>
        <div class="info" data-edit="${c.id}">
          <div class="linha1"><span class="nome">${esc(c.nome)}</span><span class="valor">${brl(c.pago ? valorPagoDe(c) : c.previsto)}</span></div>
          <div class="linha2"><span class="dia">dia ${dd}</span><span class="cat">${esc(c.cat)}</span><span class="sit">${s.txt}</span></div>
        </div>
      </li>`;
    }).join("");
    lista.querySelectorAll("[data-toggle]").forEach((b) => b.addEventListener("click", () => alternarPago(b.dataset.toggle)));
    lista.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => abrirConta(b.dataset.edit)));
  } else if (state.aba === "entradas") {
    if (!entradas.length) {
      lista.innerHTML = vazioMes("entradas");
      ligarCopiar();
      return;
    }
    lista.innerHTML = entradas.map((e) => `<li class="item ${e.recebido ? "pago" : "avencer"}">
        <button class="check" data-toggle="${e.id}" aria-label="${e.recebido ? "Desmarcar" : "Marcar como recebido"}">${e.recebido ? "✓" : ""}</button>
        <div class="info" data-edit="${e.id}">
          <div class="linha1"><span class="nome">${esc(e.fonte)}</span><span class="valor">${brl(e.recebido ? (e.valorRecebido ?? e.previsto) : e.previsto)}</span></div>
          <div class="linha2"><span class="sit">${e.recebido ? "Recebido" + (e.recebidoPor ? ` · ${e.recebidoPor}` : "") : "Aguardando"}</span></div>
        </div>
      </li>`).join("");
    lista.querySelectorAll("[data-toggle]").forEach((b) => b.addEventListener("click", () => alternarRecebido(b.dataset.toggle)));
    lista.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => abrirEntrada(b.dataset.edit)));
  } else {
    lista.innerHTML = resumoHTML(contas);
  }
}

function vazioMes(tipo) {
  const ant = somaMes(state.mes, -1);
  const temAnt = (tipo === "contas" ? state.contas : state.entradas).some((x) => x.mes === ant && x.fixa);
  return `<li class="vazio">
    <p>Nenhuma ${tipo === "contas" ? "conta" : "entrada"} em ${nomeMes(state.mes)}.</p>
    ${temAnt ? `<button class="btn" id="btn-copiar">Copiar as fixas de ${nomeMes(ant)}</button>` : ""}
    <p class="dica">Ou toque em + para lançar uma.</p>
  </li>`;
}

function ligarCopiar() {
  const b = $("#btn-copiar");
  if (b) b.addEventListener("click", copiarFixas);
}

async function copiarFixas() {
  const ant = somaMes(state.mes, -1);
  const batch = writeBatch(db);
  let n = 0;
  for (const c of state.contas.filter((x) => x.mes === ant && x.fixa)) {
    const dia = c.venc.slice(8);
    batch.set(doc(C("contas")), {
      mes: state.mes, venc: `${state.mes}-${dia}`, nome: c.nome, cat: c.cat, previsto: c.previsto,
      fixa: true, pago: false, valorPago: null, pagoPor: null, obs: "",
    });
    n++;
  }
  for (const e of state.entradas.filter((x) => x.mes === ant && x.fixa)) {
    if (state.entradas.some((x) => x.mes === state.mes && x.fonte === e.fonte)) continue;
    batch.set(doc(C("entradas")), {
      mes: state.mes, fonte: e.fonte, previsto: e.previsto, fixa: true, recebido: false, valorRecebido: null, recebidoPor: null,
    });
    n++;
  }
  await batch.commit();
  toast(`${n} lançamentos criados em ${nomeMes(state.mes)}`);
}

function resumoHTML(contas) {
  const porCat = {};
  for (const c of contas) porCat[c.cat] = (porCat[c.cat] || 0) + (c.previsto || 0);
  const linhas = Object.entries(porCat).sort((a, b) => b[1] - a[1]);
  const max = linhas.length ? linhas[0][1] : 1;

  // saldo acumulado desde o primeiro mês registrado até o mês aberto
  const meses = [...new Set([...state.contas, ...state.entradas].map((x) => x.mes))].sort().filter((m) => m <= state.mes);
  let acum = 0;
  const hist = meses.map((m) => {
    const ent = state.entradas.filter((e) => e.mes === m).reduce((s, e) => s + (e.previsto || 0), 0);
    const des = state.contas.filter((c) => c.mes === m).reduce((s, c) => s + (c.previsto || 0), 0);
    acum += ent - des;
    return { m, saldo: ent - des, acum };
  });

  return `<li class="bloco">
      <h3>Para onde vai o dinheiro em ${nomeMes(state.mes)}</h3>
      ${linhas.map(([cat, v]) => `<div class="cat-linha">
        <div class="cat-top"><span>${esc(cat)}</span><span>${brl(v)}</span></div>
        <div class="cat-barra"><div style="width:${Math.max(3, (v / max) * 100)}%"></div></div>
      </div>`).join("") || "<p class='dica'>Sem contas neste mês.</p>"}
    </li>
    <li class="bloco">
      <h3>Saldo previsto mês a mês</h3>
      <table class="hist"><thead><tr><th>Mês</th><th>Saldo</th><th>Acumulado</th></tr></thead><tbody>
      ${hist.map((h) => `<tr><td>${nomeMes(h.m)}</td><td class="${h.saldo < 0 ? "neg" : ""}">${brl(h.saldo)}</td><td class="${h.acum < 0 ? "neg" : ""}">${brl(h.acum)}</td></tr>`).join("")}
      </tbody></table>
    </li>`;
}

/* ---------- Ações ---------- */

async function alternarPago(id) {
  const c = state.contas.find((x) => x.id === id);
  if (!c) return;
  if (c.pago) {
    await updateDoc(D("contas", id), { pago: false, valorPago: null, pagoPor: null, pagoEm: null });
  } else {
    await updateDoc(D("contas", id), { pago: true, valorPago: c.valorPago ?? c.previsto, pagoPor: quem(), pagoEm: new Date().toISOString() });
    toast(`${c.nome} marcado como pago`);
  }
}

async function alternarRecebido(id) {
  const e = state.entradas.find((x) => x.id === id);
  if (!e) return;
  if (e.recebido) {
    await updateDoc(D("entradas", id), { recebido: false, valorRecebido: null, recebidoPor: null });
  } else {
    await updateDoc(D("entradas", id), { recebido: true, valorRecebido: e.previsto, recebidoPor: quem() });
  }
}

/* ---------- Formulário (folha inferior) ---------- */

const folha = $("#folha");
let editando = null; // { tipo, id }

function numero(v) {
  if (v === "" || v == null) return null;
  const n = Number(String(v).replace(/\./g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}
function fmtNum(n) {
  return n == null ? "" : n.toFixed(2).replace(".", ",");
}

$("#f-cat").innerHTML = CATEGORIAS.map((c) => `<option>${c}</option>`).join("");

function abrirConta(id) {
  const c = id ? state.contas.find((x) => x.id === id) : null;
  editando = { tipo: "conta", id: c?.id || null };
  $("#folha-titulo").textContent = c ? "Editar conta" : "Nova conta";
  $("#campos-conta").hidden = false;
  $("#campos-entrada").hidden = true;
  $("#f-nome").value = c?.nome || "";
  $("#f-cat").value = c?.cat || "Outros";
  $("#f-valor").value = fmtNum(c?.previsto ?? null);
  $("#f-venc").value = c?.venc || `${state.mes}-${hojeISO().slice(8)}`;
  $("#f-pago").checked = !!c?.pago;
  $("#f-valorpago").value = fmtNum(c?.valorPago ?? null);
  $("#f-fixa").checked = c ? !!c.fixa : false;
  $("#f-obs").value = c?.obs || "";
  $("#f-todos").checked = false;
  $("#linha-todos").hidden = !c;
  $("#btn-excluir").hidden = !c;
  $("#btn-excluir").dataset.confirmar = "";
  $("#btn-excluir").textContent = "Excluir";
  folha.hidden = false;
  setTimeout(() => $("#f-nome").focus(), 50);
}

function abrirEntrada(id) {
  const e = id ? state.entradas.find((x) => x.id === id) : null;
  editando = { tipo: "entrada", id: e?.id || null };
  $("#folha-titulo").textContent = e ? "Editar entrada" : "Nova entrada";
  $("#campos-conta").hidden = true;
  $("#campos-entrada").hidden = false;
  $("#e-fonte").value = e?.fonte || "";
  $("#e-valor").value = fmtNum(e?.previsto ?? null);
  $("#e-recebido").checked = !!e?.recebido;
  $("#e-valorrec").value = fmtNum(e?.valorRecebido ?? null);
  $("#e-fixa").checked = e ? !!e.fixa : false;
  $("#btn-excluir").hidden = !e;
  $("#btn-excluir").dataset.confirmar = "";
  $("#btn-excluir").textContent = "Excluir";
  folha.hidden = false;
}

$("#fab").addEventListener("click", () => (state.aba === "entradas" ? abrirEntrada(null) : abrirConta(null)));
$("#btn-cancelar").addEventListener("click", () => { folha.hidden = true; });
folha.addEventListener("click", (e) => { if (e.target === folha) folha.hidden = true; });

$("#form-item").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  try {
    if (editando.tipo === "conta") {
      const venc = $("#f-venc").value;
      const previsto = numero($("#f-valor").value);
      if (!$("#f-nome").value.trim() || previsto == null || !venc) return toast("Preencha nome, valor e vencimento.");
      const pago = $("#f-pago").checked;
      const antigo = editando.id ? state.contas.find((x) => x.id === editando.id) : null;
      const dados = {
        nome: $("#f-nome").value.trim(), cat: $("#f-cat").value, previsto, venc, mes: venc.slice(0, 7),
        fixa: $("#f-fixa").checked, obs: $("#f-obs").value.trim(), pago,
        valorPago: pago ? (numero($("#f-valorpago").value) ?? previsto) : null,
        pagoPor: pago ? (antigo?.pago ? antigo.pagoPor : quem()) : null,
      };
      if (editando.id) await updateDoc(D("contas", editando.id), dados);
      else await addDoc(C("contas"), dados);
      // aplica dia e valor também nos meses seguintes da mesma conta
      if (antigo && $("#f-todos").checked) {
        const dia = venc.slice(8);
        const seguintes = state.contas.filter((x) => x.id !== antigo.id && x.nome === antigo.nome && x.mes > dados.mes);
        if (seguintes.length) {
          const batch = writeBatch(db);
          for (const x of seguintes) batch.update(D("contas", x.id), { venc: `${x.mes}-${dia}`, previsto, nome: dados.nome, cat: dados.cat });
          await batch.commit();
          toast(`Atualizado também em ${seguintes.length} meses seguintes`);
        }
      }
    } else {
      const previsto = numero($("#e-valor").value);
      if (!$("#e-fonte").value.trim() || previsto == null) return toast("Preencha a fonte e o valor.");
      const recebido = $("#e-recebido").checked;
      const antigo = editando.id ? state.entradas.find((x) => x.id === editando.id) : null;
      const dados = {
        fonte: $("#e-fonte").value.trim(), previsto, mes: antigo?.mes || state.mes, fixa: $("#e-fixa").checked, recebido,
        valorRecebido: recebido ? (numero($("#e-valorrec").value) ?? previsto) : null,
        recebidoPor: recebido ? (antigo?.recebido ? antigo.recebidoPor : quem()) : null,
      };
      if (editando.id) await updateDoc(D("entradas", editando.id), dados);
      else await addDoc(C("entradas"), dados);
    }
    folha.hidden = true;
    toast("Salvo");
  } catch (err) {
    toast("Não foi possível salvar: " + (err.code || err.message));
  }
});

$("#btn-excluir").addEventListener("click", async (ev) => {
  const b = ev.currentTarget;
  if (!b.dataset.confirmar) {
    b.dataset.confirmar = "1";
    b.textContent = "Toque de novo para excluir";
    return;
  }
  const col = editando.tipo === "conta" ? "contas" : "entradas";
  await deleteDoc(D(col, editando.id));
  folha.hidden = true;
  toast("Excluído");
});

/* ---------- Toast ---------- */

let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

// atualiza "vence em X dias" quando o app volta para a frente
document.addEventListener("visibilitychange", () => { if (!document.hidden) render(); });
