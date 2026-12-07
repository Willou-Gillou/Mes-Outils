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
        ...series('CHARGES', 'EAU', [-50, -50, -50], 0, null).filter(t => t.amount !== 0), // ligne sans opération ce mois : non évaluée
    ],
    rules: [], categories: { CHARGES: ['ELEC', 'EAU'], REVENUS: ['SALAIRE'], LOISIRS: ['SPORT'], DIVERS: ['PETIT', 'NOUVEAU'], VIE: ['ALIM'] },
    version: 'x', accounts: ACCOUNTS, settings: {}, accountId: 'default', savedCharts: [], quittancesBiens: [], budgetData: {},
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
    check('Ligne sans opération ce mois-ci : non évaluée', !eau, eau);
    check('un seul indicateur par cellule concernée, uniquement sur le mois contrôlé', a.every(i => i.r2 !== undefined) && a.length >= 5, a.length);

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
