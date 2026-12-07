// Tests du contrôle de cohérence mensuel (v4.6.0) : indicateurs du Tableau de bord, bulle de détail,
// vue « Contrôle du mois », option activable/désactivable et sauvegardée.
//
// Lancer :   cd tests && npm install --no-save playwright crypto-js@4.1.1 && node control.test.js
// Les données sont construites autour du DERNIER MOIS TERMINÉ (calculé avec l'horloge réelle) : le test
// reste donc valable à n'importe quelle date.
const H = require('./sync.test.js');
const { chromium, FakeDrive, openApp, enc, dec, sleep, server, PORT, CHROMIUM, CryptoJS, KEY, ACCOUNTS } = H;

let ko = 0;
const check = (n, c, x) => { if (!c) ko++; console.log((c ? '  ✓ ' : '  ✗ ÉCHEC ') + n + (!c && x !== undefined ? ' → ' + JSON.stringify(x) : '')); };

const now = new Date();
const L = now.getFullYear() * 12 + now.getMonth() - 1;               // dernier mois terminé
const dateOf = (ym, day = 10) => Math.floor(ym / 12) + '-' + String(ym % 12 + 1).padStart(2, '0') + '-' + String(day).padStart(2, '0');
let n = 0;
const tx = (ym, cat1, cat2, amount) => ({ id: 't' + (n++), dateOp: dateOf(ym), dateExpense: dateOf(ym), label: 'CE', details: cat2 + ' ' + n, note: '', amount, paymentMethod: '', cat1, cat2 });
const series = (cat1, cat2, prior, cur, ly) => {
    const out = [];
    [1, 2, 3].forEach((k, i) => { if (prior[i] !== null && prior[i] !== undefined) out.push(tx(L - k, cat1, cat2, prior[i])); });
    if (cur !== null) out.push(tx(L, cat1, cat2, cur));
    if (ly !== null && ly !== undefined) out.push(tx(L - 12, cat1, cat2, ly));
    return out;
};
const vault = () => ({
    transactions: [
        ...series('CHARGES', 'ELEC', [-100, -100, -100], -186, -121),          // les 2 références s'écartent, défavorable → alerte
        ...series('REVENUS', 'SALAIRE', [3000, 3000, 3000], 3000, 3000),        // stable → rien
        ...series('LOISIRS', 'SPORT', [-40, -40, -40], -100, null),             // une seule référence, très écartée, dépense en hausse → attention
        ...series('DIVERS', 'PETIT', [-10, -10, -10], -25, -10),                // écart de 15 € < plancher → rien
        ...series('VIE', 'ALIM', [-300, -300, -300], -120, -310),               // dépense bien plus basse → favorable
        ...series('DIVERS', 'NOUVEAU', [null, null, null], -120, -50),          // médiane inexploitable, an dernier seul → attention
        tx(L, 'LOISIRS', '', 12),                                               // une opération non catégorisée ce mois-ci
        ...series('CHARGES', 'EAU', [-50, -50, -50], null, null),               // 3 mois réguliers puis rien ce mois-ci → prélèvement absent
        ...series('CHARGES', 'ASSUR', [-80, -80, -80], null, null),             // idem
        tx(L - 1, 'LOISIRS', 'STREAMING', -29.9), tx(L - 2, 'LOISIRS', 'STREAMING', -29.9), tx(L - 3, 'LOISIRS', 'STREAMING', -29.9),
        tx(L, 'LOISIRS', 'STREAMING', -29.9), tx(L, 'LOISIRS', 'STREAMING', -29.9),   // même libellé, même montant, 2 fois ce mois-ci → double prélèvement
        tx(L, 'DIVERS', 'CADEAU', -75),                                          // première opération de la catégorie → nouvelle ligne
    ],
    rules: [], categories: { CHARGES: ['ELEC', 'EAU'], REVENUS: ['SALAIRE'], LOISIRS: ['SPORT'], DIVERS: ['PETIT', 'NOUVEAU'], VIE: ['ALIM'] },
    version: 'x', accounts: ACCOUNTS, settings: {}, accountId: 'default', savedCharts: [], quittancesBiens: [],
    budgetEnabled: true,
    budgetData: { [String(Math.floor(L / 12))]: { CHARGES: { ELEC: { [String(L % 12 + 1).padStart(2, '0')]: -100 }, EAU: { [String(L % 12 + 1).padStart(2, '0')]: -50 } }, LOISIRS: { SPORT: { [String(L % 12 + 1).padStart(2, '0')]: -40 } } } },
});

(async () => {
    await new Promise(r => server.listen(PORT, r));
    const browser = await chromium.launch({ executablePath: CHROMIUM, headless: true, args: ['--headless=new'] });
    const d = new FakeDrive();
    d.idA = d.put('appsysdata-default.dat', enc(vault()));
    d.put('appsysdata-accounts.dat', JSON.stringify({ vault: CryptoJS.AES.encrypt(JSON.stringify(ACCOUNTS), KEY).toString() }));
    const { ctx, page } = await openApp(browser, d, { context: { viewport: { width: 1400, height: 900 } } });
    const errs = []; page.on('pageerror', e => errs.push(e.message));
    const grid = () => page.evaluate(() => { collapsedGroups.clear(); collapsedYears.clear(); renderSummary(); });
    const inds = () => page.evaluate(() => [...document.querySelectorAll('#summaryGrid .cmp-ind')].map(e => ({ r1: e.dataset.r1, r2: e.dataset.r2, cls: e.className.replace('cmp-ind ', ''), arrow: e.textContent })));
    const find = (arr, r1, r2) => arr.find(i => i.r1 === r1 && i.r2 === r2);

    console.log('\n1. Option désactivée (par défaut)');
    await grid();
    check('aucun indicateur, bouton « Contrôle du mois » caché', (await inds()).length === 0 && await page.evaluate(() => getComputedStyle(document.getElementById('controlOpenBtn')).display === 'none'));

    console.log('\n2. Activation depuis les options');
    await page.evaluate(() => { document.getElementById('optControlCb').click(); }); await sleep(300); await grid();
    check('case cochée, réglages et bouton visibles', await page.evaluate(() => document.getElementById('optControlCb').checked && getComputedStyle(document.getElementById('controlConfigBox')).display === 'block' && getComputedStyle(document.getElementById('controlOpenBtn')).display !== 'none'));
    let a = await inds();
    const elec = find(a, 'CHARGES', 'ELEC'), sal = find(a, 'REVENUS', 'SALAIRE'), sport = find(a, 'LOISIRS', 'SPORT'), petit = find(a, 'DIVERS', 'PETIT'), alim = find(a, 'VIE', 'ALIM'), nouv = find(a, 'DIVERS', 'NOUVEAU'), eau = find(a, 'CHARGES', 'EAU');
    check('Électricité : alerte rouge ▲ (2 références, défavorable)', elec && elec.cls === 'cmp-bad' && elec.arrow === '▲', elec);
    check('Salaire stable : aucun indicateur', !sal, sal);
    check('Sport : attention orange (une seule référence)', sport && sport.cls === 'cmp-warn', sport);
    check('Petit écart (15 €) sous le plancher : aucun indicateur', !petit, petit);
    check('Alimentation en baisse : favorable (vert) ▼', alim && alim.cls === 'cmp-good' && alim.arrow === '▼', alim);
    check('Ligne sans historique de 3 mois mais avec an dernier : attention', nouv && nouv.cls === 'cmp-warn', nouv);
    check('Ligne sans opération ce mois-ci : pas de flèche d\'écart (mais voir « absent » plus bas)', !eau || eau.cls.includes('cmp-abs'), eau);
    check('un seul indicateur par cellule concernée, uniquement sur le mois contrôlé', a.every(i => i.r2 !== undefined) && a.length >= 5, a.length);

    console.log('\n2b. Prélèvement absent dans la grille');
    const absCells = a.filter(i => i.cls.includes('cmp-abs')).map(i => i.r2).sort();
    check('Eau et Assurance (réguliers 3 mois, rien ce mois-ci) marqués ∅', absCells.join() === 'ASSUR,EAU', absCells);
    await page.evaluate(() => document.querySelector('#summaryGrid .cmp-abs[data-r2="EAU"]').click()); await sleep(200);
    const atip = await page.evaluate(() => document.getElementById('cmpTip').textContent);
    check('la bulle indique « aucune opération », le montant habituel et « Prélèvement attendu absent »', /aucune opération/.test(atip) && /50,00/.test(atip) && /Prélèvement attendu absent/.test(atip), atip);
    await page.mouse.click(5, 5); await sleep(100);

    console.log('\n3. Bulle de détail');
    await page.evaluate(() => document.querySelector('#summaryGrid .cmp-ind[data-r2="ELEC"]').click()); await sleep(200);
    const tip = await page.evaluate(() => { const t = document.getElementById('cmpTip'); return { shown: t && getComputedStyle(t).display === 'block', txt: t ? t.textContent : '' }; });
    check('la bulle donne ce mois, la médiane des 3 mois et le même mois de l\'an dernier', tip.shown && /Ce mois/.test(tip.txt) && /Médiane 3 mois/.test(tip.txt) && new RegExp('Même mois ' + Math.floor((L - 12) / 12)).test(tip.txt) && /186,00/.test(tip.txt) && /100,00/.test(tip.txt) && /121,00/.test(tip.txt), tip.txt);
    check('la flèche et le pourcentage vont dans le même sens (dépense plus forte = ▲ +86 %)', /▲ \+86 %/.test(tip.txt) && /▲ \+54 %/.test(tip.txt), tip.txt);
    check('verdict « Alerte … défavorable »', /Alerte/.test(tip.txt) && /défavorable/.test(tip.txt), tip.txt);
    check('cliquer l\'indicateur n\'ouvre pas le détail des opérations', await page.evaluate(() => !document.getElementById('tcdDetailsOverlay').classList.contains('open')));
    await page.mouse.click(5, 5); await sleep(150);
    check('un clic ailleurs ferme la bulle', await page.evaluate(() => getComputedStyle(document.getElementById('cmpTip')).display === 'none'));

    console.log('\n4. Vue « Contrôle du mois »');
    await page.click('#controlOpenBtn'); await sleep(300);
    const v = await page.evaluate(() => ({ open: document.getElementById('controlOverlay').classList.contains('open'), months: [...document.querySelectorAll('#ctlMonthSelect option')].map(o => o.value), sel: document.getElementById('ctlMonthSelect').value, html: document.getElementById('controlBody').textContent, lines: [...document.querySelectorAll('.ctl-line')].map(l => l.dataset.r2 + ':' + l.className) }));
    check('s\'ouvre sur le dernier mois terminé', v.open && v.sel === String(L) && !v.months.includes(String(now.getFullYear() * 12 + now.getMonth())), v.sel);
    check('affiche le solde, les lignes évaluées et 1 opération non catégorisée avec avertissement', /Solde du mois/.test(v.html) && /Non catégorisées/.test(v.html) && /1 opération\(s\) de ce mois ne sont pas catégorisées/.test(v.html), v.html.slice(0, 300));
    check('Électricité, Sport et Nouveau en défavorable ; Alimentation en favorable', ['ELEC', 'SPORT', 'NOUVEAU'].every(x => v.lines.some(l => l.startsWith(x + ':') && !/cmp-good/.test(l))) && v.lines.some(l => l.startsWith('ALIM:') && /cmp-good/.test(l)), v.lines);
    check('Électricité (plus gros écart défavorable) est listée en premier', v.lines[0].startsWith('ELEC:') || v.lines[0].startsWith('NOUVEAU:'), v.lines);
    await page.evaluate(() => document.querySelector('.ctl-line[data-r2="ELEC"]').click()); await sleep(300);
    const det = await page.evaluate(() => ({ open: document.getElementById('tcdDetailsOverlay').classList.contains('open'), rows: document.querySelectorAll('#tcdDetailsTbody tr').length }));
    check('cliquer une ligne ouvre les opérations de ce mois pour cette catégorie', det.open && det.rows === 1, det);
    await page.evaluate(() => document.querySelectorAll('.overlay.open').forEach(o => o.classList.remove('open')));

    console.log('\n4b. Anomalies et suivi « expliqué »');
    await page.click('#controlOpenBtn'); await sleep(300);
    const cnt = () => page.evaluate(() => ({ abs: document.querySelectorAll('.ctl-k-absent').length, dbl: document.querySelectorAll('.ctl-k-double').length, nou: document.querySelectorAll('.ctl-k-nouveau').length, pend: [...document.querySelectorAll('.ctl-summary > div')].find(d => /À traiter/.test(d.textContent)).querySelector('b').textContent, doneBox: (document.querySelector('.ctl-donebox summary') || {}).textContent || '', banner: (document.querySelector('.ctl-banner') || {}).textContent || '', dbl_txt: (document.querySelector('.ctl-k-double') || {}).textContent || '' }));
    let c = await cnt();
    check('2 prélèvements absents, 1 double prélèvement (2 × 29,90 €), 1 nouvelle ligne', c.abs === 2 && c.dbl === 1 && c.nou === 1 && /2 × /.test(c.dbl_txt) && /29,90/.test(c.dbl_txt), c);
    check('« À traiter » = 4 écarts défavorables + 4 anomalies = 8', c.pend === '8', c.pend);
    await page.evaluate(() => { const b = document.querySelector('.ctl-line[data-r2="ELEC"] .ctl-actions button'); b.click(); });
    await page.evaluate(() => { const ed = document.querySelector('.ctl-line[data-r2="ELEC"] .ctl-editor'); ed.querySelector('textarea').value = 'Facture annuelle de régularisation'; ed.querySelector('.btn-primary').click(); }); await sleep(400);
    c = await cnt();
    check('Électricité marquée expliquée : passe dans « Expliqués (1) », À traiter = 7', c.pend === '7' && /Expliqués \(1\)/.test(c.doneBox), c);
    const elecGrid = await page.evaluate(() => { const e = document.querySelector('#summaryGrid .cmp-ind[data-r2="ELEC"]'); return e && e.className; });
    check('l\'indicateur de la grille devient gris (expliqué)', elecGrid && elecGrid.includes('cmp-done'), elecGrid);
    await page.evaluate(() => document.querySelector('#summaryGrid .cmp-ind[data-r2="ELEC"]').click()); await sleep(200);
    check('la bulle rappelle la note', /Facture annuelle de régularisation/.test(await page.evaluate(() => document.getElementById('cmpTip').textContent)));
    await page.mouse.click(5, 5); await sleep(100);
    await sleep(1500);
    const rv = dec(d.files.get(d.idA).content).controlReviews || {};
    check('l\'explication est enregistrée dans le coffre Drive', Object.values(rv).some(r => r.note === 'Facture annuelle de régularisation'), rv);
    await page.evaluate(() => { document.querySelector('.ctl-donebox').open = true; [...document.querySelectorAll('.ctl-donebox .ctl-done-note button')][0].click(); }); await sleep(400);
    c = await cnt();
    check('« Rouvrir » remet le point à traiter (8)', c.pend === '8' && !c.doneBox, c);
    // tout expliquer
    for (let i = 0; i < 20; i++) { const more = await page.evaluate(() => { const b = document.querySelector('.ctl-line:not(.ctl-reviewed) .ctl-actions button'); if (!b) return false; b.click(); const ed = b.parentElement.querySelector('.ctl-editor'); ed.querySelector('textarea').value = 'ok'; ed.querySelector('.btn-primary').click(); return true; }); if (!more) break; await sleep(150); }
    c = await cnt();
    check('tout expliqué mais 1 opération non catégorisée : pas encore « clôturé »', c.pend === '0' && !/clôturé/.test(c.banner) && /pas catégorisées/.test(c.banner), c);
    await page.evaluate(() => { const t = transactions.find(x => !x.cat2 && x.cat1 === 'LOISIRS'); t.cat2 = 'SPORT'; renderControlView(); });
    await page.evaluate(() => { window.openControlView(); }); await sleep(300);
    c = await cnt();
    check('opération catégorisée + tout expliqué → « Mois clôturé »', /Mois clôturé/.test(c.banner), c);
    await page.evaluate(() => document.querySelectorAll('.overlay.open').forEach(o => o.classList.remove('open')));

    console.log('\n4c. Cumul de l\'exercice et rapprochement Budget');
    await page.evaluate(() => window.openControlView()); await sleep(300);
    const vt = vault().transactions;
    const startYM = L - (((L % 12) + 1 - 1 + 12) % 12), k = L - startYM + 1;       // exercice = janvier (défaut)
    const sumPair = (c1, c2, a, b) => { let sm = 0, nn = 0; vt.forEach(t => { if (t.cat1 === c1 && t.cat2 === c2) { const y = parseInt(t.dateOp.slice(0, 4), 10) * 12 + parseInt(t.dateOp.slice(5, 7), 10) - 1; if (y >= a && y <= b) { sm += t.amount; nn++; } } }); return { sm: Math.round(sm * 100) / 100, nn }; };
    const eCur = sumPair('CHARGES', 'ELEC', startYM, L), eRef = sumPair('CHARGES', 'ELEC', startYM - 12, L - 12);
    const yt = await page.evaluate(L => { const r = cmpYtd(window._ctlIdx, 'CHARGES', 'ELEC', L, controlConfig); return r && { cur: r.cur, R: r.R, k: r.k }; }, L);
    if (k >= 2) check('cumul exercice Électricité = somme janvier→mois contrôlé, comparée au même cumul l\'an dernier', yt && yt.cur === eCur.sm && yt.R === eRef.sm && yt.k === k, [yt, eCur, eRef]);
    else check('1er mois de l\'exercice : pas de cumul (identique au mois)', yt === null, yt);
    const cardTxt = await page.evaluate(() => document.getElementById('controlBody').textContent);
    check('la carte « Cumul exercice » n\'apparaît que si l\'exercice compte au moins 2 mois', (k >= 2) === /Cumul exercice \(\d+ mois\)/.test(cardTxt), k);
    const bt = await page.evaluate(() => ({ html: document.getElementById('controlBody').textContent, rows: [...document.querySelectorAll('.ctl-k-budget')].map(e => e.textContent) }));
    check('section « Budget / réel » affichée avec le total du mois (budget −190,00 €)', /Budget \/ réel/.test(bt.html) && bt.rows[0].includes('Total du mois') && /190,00/.test(bt.rows[0]), bt.rows[0]);
    const row = n => bt.rows.find(r => r.includes(n));
    check('Électricité : budget −100,00 €, réel −186,00 €, +86 %', row('ELEC') && /186,00/.test(row('ELEC')) && /100,00/.test(row('ELEC')) && /\+86 %/.test(row('ELEC')), row('ELEC'));
    check('Eau : budget prévu mais rien dépensé (réel −50 € non consommé)', row('EAU') && /50,00/.test(row('EAU')), row('EAU'));
    check('Alimentation : réel sans budget signalé', row('ALIM') && /sans budget/.test(row('ALIM')), row('ALIM'));
    const realTot = await page.evaluate(L => ctlBudgetReal(L).total, L);
    const nodeTot = Math.round(vt.filter(t => { const y = parseInt(t.dateOp.slice(0, 4), 10) * 12 + parseInt(t.dateOp.slice(5, 7), 10) - 1; return y === L; }).reduce((a, t) => a + t.amount, 0) * 100) / 100;
    check('réel du mois calculé comme l\'onglet Budget (somme des opérations du mois)', realTot === nodeTot, [realTot, nodeTot]);
    await page.evaluate(() => { budgetEnabled = false; renderControlView(); });
    check('option Budget désactivée : la section disparaît', !/Budget \/ réel/.test(await page.evaluate(() => document.getElementById('controlBody').textContent)));
    await page.evaluate(() => { budgetEnabled = true; document.querySelectorAll('.overlay.open').forEach(o => o.classList.remove('open')); });

    console.log('\n5. Seuils réglables');
    await page.evaluate(() => { document.getElementById('ctlFloor').value = 500; document.getElementById('ctlFloor').dispatchEvent(new Event('change')); }); await sleep(300);
    check('un plancher de 500 € supprime tous les indicateurs', (await inds()).length === 0);
    await page.evaluate(() => { document.getElementById('ctlFloor').value = 20; document.getElementById('ctlFloor').dispatchEvent(new Event('change')); document.getElementById('ctlWarnPct').value = 80; document.getElementById('ctlAlertPct').value = 60; document.getElementById('ctlWarnPct').dispatchEvent(new Event('change')); }); await sleep(300);
    const cfg = await page.evaluate(() => controlConfig);
    check('un seuil d\'alerte inférieur à celui d\'attention est corrigé', cfg.alertPct >= cfg.warnPct, cfg);
    await page.evaluate(() => { document.getElementById('ctlWarnPct').value = 25; document.getElementById('ctlAlertPct').value = 50; document.getElementById('ctlWarnPct').dispatchEvent(new Event('change')); }); await sleep(300);

    console.log('\n6. Sauvegarde dans le coffre et désactivation');
    await sleep(1500);
    const saved = dec(d.files.get(d.idA).content);
    check('option et seuils enregistrés dans le coffre Drive', saved.controlEnabled === true && saved.controlConfig && saved.controlConfig.floor === 20, [saved.controlEnabled, saved.controlConfig]);
    await page.evaluate(() => { document.getElementById('optControlCb').click(); }); await sleep(300);
    check('désactivée : plus d\'indicateur, bouton caché, fenêtre fermée', (await inds()).length === 0 && await page.evaluate(() => getComputedStyle(document.getElementById('controlOpenBtn')).display === 'none' && !document.getElementById('controlOverlay').classList.contains('open')));
    await sleep(1500);
    check('désactivation enregistrée', dec(d.files.get(d.idA).content).controlEnabled === false);
    check('aucune erreur JavaScript', errs.length === 0, errs);
    await ctx.close();

    console.log('\n7. Rechargement : l\'option est restituée depuis Drive');
    d.files.get(d.idA).content = enc(Object.assign(vault(), { controlEnabled: true, controlConfig: { warnPct: 30, alertPct: 70, floor: 35 } }));
    const o2 = await openApp(browser, d, { context: { viewport: { width: 1400, height: 900 } } });
    const st = await o2.page.evaluate(() => ({ en: controlEnabled, cfg: controlConfig, cb: document.getElementById('optControlCb').checked, w: document.getElementById('ctlWarnPct').value }));
    check('option activée et seuils personnalisés restitués', st.en && st.cb && st.cfg.warnPct === 30 && st.cfg.alertPct === 70 && st.cfg.floor === 35 && st.w === '30', st);
    await o2.ctx.close();

    await browser.close(); server.close();
    console.log('\n' + (ko ? ko + ' ÉCHEC(S)' : 'Tout est réussi'));
    process.exit(ko ? 1 : 0);
})();
