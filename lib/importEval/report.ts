/**
 * Rapport Markdown du banc d'import PDF (#521). Pur : rend du texte.
 * `local` : vrai PDF, A/B/C seulement, jamais le texte du PDF (page + sorte de ligne).
 */
import { countOf } from '@/lib/plural';
import { D_COLUMNS, lostKind, type CaseScore, type Indicators, type SessionScore } from './score';

export const PIEGES: Record<number, string> = {
  1: 'Charge relative à la série précédente',
  2: 'Complexes',
  3: '% du RM d\'un autre mouvement',
  4: 'Fourchettes',
  5: 'Alternatives',
  6: 'Gym en % du max, plafond',
  7: 'Séquences avec pauses',
  8: 'Formats composés',
  9: 'Hors catalogue / autre nom',
  10: 'Titre mal orthographié',
  11: 'Profil generic (chemin)',
};

const p = (n: number) => `${n} %`;

/** Défauts d'une séance, pour classer les pires. */
export function faults(s: SessionScore): number {
  return s.lines.filter(l => l.verdict !== 'canonique').length
    + (s.orderOk ? 0 : 1)
    + s.notesLines
    + (s.columns.score_type ? 0 : 1) + (s.columns.text_mode ? 0 : 1)
    + (s.d ? Object.values(s.d).filter(ok => !ok).length : 0);
}

/** Première ligne fautive : forme de l'éditeur d'abord, puis sens. */
export function faultyLine(s: SessionScore, local = false): string {
  const bad = s.lines.find(l => l.verdict !== 'canonique');
  if (bad) {
    if (local) return `page ${s.page} : ligne ${bad.kind ?? 'non lue'} ${bad.verdict}`;
    return bad.rewritten ? `\`${bad.line}\` → \`${bad.rewritten}\` (${bad.verdict})` : `\`${bad.line}\` (brute)`;
  }
  const at = local ? `page ${s.page} : ` : '';
  if (!s.orderOk) return `${at}ordre différent de celui de l'éditeur`;
  if (s.notesLines) return `${at}${countOf(s.notesLines, 'ligne rangée', 'lignes rangées')} dans les notes`;
  const diff = s.descriptionDiff?.first;
  if (diff) return `attendu \`${diff.expected ?? '—'}\`, obtenu \`${diff.actual ?? '—'}\``;
  if (s.d) {
    const cols = D_COLUMNS.filter(c => !s.d![c]);
    if (cols.length) return `colonnes : ${cols.join(', ')}`;
  }
  return `${at}score_type / text_mode absents`;
}

export function indicatorsTable(ind: Indicators, withD = true): string {
  const rows: [string, string][] = withD ? [
    ['Séances attendues', String(ind.seances)],
    ['Prêtes sans Modifier', p(ind.pct_pretes)],
    ['Prêtes si score_type / text_mode étaient posés', p(ind.pct_pretes_hors_C)],
  ] : [];
  rows.push(
    ['Lignes de description', String(ind.lignes)],
    ['Lignes canoniques', p(ind.pct_canoniques)],
    ['Lignes structurées (réécrites autrement)', p(ind.pct_structurees)],
    ['Lignes brutes (wod_json.free_text)', p(ind.pct_brutes)],
    ['Lignes rangées dans les notes', String(ind.lignes_notes)],
    ['score_type juste', p(ind.pct_score_type)],
    ['text_mode = lines', p(ind.pct_text_mode)],
    ['Lignes au texte perdu (conservation)', String(ind.lignes_texte_perdu)],
  );
  if (withD) {
    rows.push(['Signalement « à vérifier » conforme (a_verifier)', p(ind.pct_a_verifier)]);
    rows.push(['Séances manquantes', String(ind.manquantes)], ['Séances inventées', String(ind.inventees)],
      ['Cas au mauvais profil', String(ind.profil_faux)]);
    for (const c of D_COLUMNS) rows.push([`Exactitude ${c}`, p(ind.exactitude[c])]);
  }
  return ['| Indicateur | Valeur |', '|---|---|', ...rows.map(([k, v]) => `| ${k} | ${v} |`)].join('\n');
}

export function trapTable(cases: CaseScore[]): string {
  const keys = [null, ...Object.keys(PIEGES).map(Number)];
  const lines = ['| Piège | Cas | Séances | Prêtes | Prêtes hors C | Lignes canoniques | Notes | Description exacte |', '|---|---|---|---|---|---|---|---|'];
  for (const k of keys) {
    const cs = cases.filter(c => c.piege === k);
    if (!cs.length) continue;
    const ss = cs.flatMap(c => c.sessions);
    const exp = ss.filter(s => s.d);
    const n = exp.length + cs.reduce((m, c) => m + c.missing.length, 0);
    const ls = ss.flatMap(s => s.lines);
    lines.push(`| ${k == null ? 'Base' : `${k}. ${PIEGES[k]}`} | ${cs.length} | ${n} | ${ss.filter(s => s.ready).length} | ${ss.filter(s => s.readyButC).length}`
      + ` | ${ls.filter(l => l.verdict === 'canonique').length}/${ls.length} | ${ss.reduce((m, s) => m + s.notesLines, 0)}`
      + ` | ${exp.filter(s => s.d!.description).length}/${n} |`);
  }
  return lines.join('\n');
}

export function worstTable(sessions: SessionScore[], local = false, n = 10): string {
  const worst = [...sessions].sort((a, b) => faults(b) - faults(a) || a.id.localeCompare(b.id)).slice(0, n);
  return ['| Séance | Défauts | Ligne fautive |', '|---|---|---|',
    ...worst.map(s => `| ${s.id} | ${faults(s)} | ${faultyLine(s, local).replace(/\|/g, '\\|')} |`)].join('\n');
}

/** Lignes au texte perdu ; en local, seulement le nombre et la sorte des éléments manquants. */
function lostTable(sessions: SessionScore[], local: boolean): string {
  const rows = sessions.flatMap(s => s.lost.map(l => {
    if (!local) return `| ${s.id} | ${l.line} | ${l.missing.map(m => `\`${m}\``).join(' ')} |`;
    const kinds: Record<string, number> = {};
    for (const m of l.missing) kinds[lostKind(m)] = (kinds[lostKind(m)] ?? 0) + 1;
    return `| ${s.id} | ${l.line} | ${Object.entries(kinds).map(([k, n]) => `${n} ${k}`).join(', ')} |`;
  }));
  if (!rows.length) return 'Aucune.';
  return ['| Séance | Ligne | Éléments manquants |', '|---|---|---|', ...rows].join('\n');
}

export function renderReport(title: string, date: string, cases: CaseScore[], ind: Indicators, regress: string[]): string {
  const sessions = cases.flatMap(c => c.sessions);
  return [
    `# ${title} — ${date}`,
    '',
    'Chemin mesuré : `detectProfile` → `parseDocument` → `entryToBoxWod` → `withWodJson` (contexte fictif, catalogue embarqué, aucun réseau).',
    '',
    '## Global',
    '',
    indicatorsTable(ind),
    '',
    '## Par piège (#521)',
    '',
    trapTable(cases),
    '',
    '## Les 10 pires séances',
    '',
    worstTable(sessions),
    '',
    '## Texte perdu (lignes source dont un élément manque dans la sortie)',
    '',
    lostTable(sessions, false),
    '',
    '## Séances manquantes',
    '',
    cases.flatMap(c => c.missing).join(', ') || 'Aucune.',
    '',
    '## Cliquet',
    '',
    'Comparaison cas par cas : séance, ligne, notes, texte perdu, signalement, colonnes (les taux globaux ci-dessus sont informatifs).',
    '',
    regress.length ? regress.map(r => `- ${r}`).join('\n') : 'Aucune baisse sur une séance ou une ligne de la référence.',
    '',
  ].join('\n');
}

export function renderLocalReport(date: string, profile: string, weekStart: string, sessions: SessionScore[], ind: Indicators): string {
  return [
    `# Import PDF — passage local d'un vrai PDF — ${date}`,
    '',
    `Profil détecté : \`${profile}\` · semaine du ${weekStart} · ${sessions.length} séances. A, B et C seulement (aucun attendu) ; le texte du PDF n'est jamais recopié.`,
    '',
    indicatorsTable(ind, false),
    '',
    '## Texte perdu (nombre et sorte des éléments, jamais le texte)',
    '',
    lostTable(sessions, true),
    '',
    '## Les 10 pires séances (page et sorte de ligne)',
    '',
    worstTable(sessions, true),
    '',
  ].join('\n');
}
