'use client';

import { useRef, useState } from 'react';
import { planRefusEnClair } from '@/lib/planRefus';
import { Download, Upload, Loader2, FileSpreadsheet, X } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import {
  decodeCsv, parseInvitationsCsv, verdictLabel,
  invitationCsvTemplate, IMPORT_MAX_ROWS,
  type ParsedInvitationFile,
} from '@/lib/invitationsCsv';
import { countOf } from '@/lib/plural';
import { parisDate } from '@/lib/datetime';

const supabase = createClient();

interface BulkResult {
  line: number;
  email: string;
  verdict: 'creee' | 'ignoree' | 'refusee';
  reason: string | null;
}

interface BulkReport {
  total: number;
  created: number;
  ignored: number;
  refused: number;
  results: BulkResult[];
}

const VERDICT_CLS: Record<string, string> = {
  creee: 'text-ax-success',
  ignoree: 'text-ax-text-secondary',
  refusee: 'text-ax-danger',
};

export default function CsvImport({
  boxId, plans, onImported, onPlanRefus, sansFormule = false, disabled = false,
}: {
  boxId: string;
  plans: Array<{ id: string; name: string }>;
  onImported: () => Promise<void> | void;
  /** Refus de plan de la base (#482) : la box a pu se remplir, le bandeau de limite se recharge. */
  onPlanRefus?: () => void;
  /** Plan sans formules (#482, Coach) : trois colonnes, ni formule ni échéance. */
  sansFormule?: boolean;
  /** Limite du plan atteinte (#482) : l'import est grisé et inactif. */
  disabled?: boolean;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [parsed, setParsed] = useState<ParsedInvitationFile | null>(null);
  const [report, setReport] = useState<BulkReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  function downloadTemplate() {
    // Le BOM fait ouvrir le modèle en UTF-8 par Excel, accents compris.
    const blob = new Blob(['\uFEFF' + invitationCsvTemplate(new Date(), sansFormule)],{ type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'modele-adherents-athlex.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  async function pick(file: File) {
    setError(null);
    setReport(null);
    setFileName(file.name);
    setParsed(parseInvitationsCsv(decodeCsv(await file.arrayBuffer()), plans, new Date(), sansFormule));
  }

  function reset() {
    setParsed(null); setReport(null); setFileName(null); setError(null);
    if (fileRef.current) fileRef.current.value = '';
  }

  /** Un seul appel : une coupure réseau ne laisse pas un import à moitié fait. */
  async function confirm() {
    if (!parsed) return;
    setRunning(true);
    setError(null);
    const { data, error: rpcError } = await supabase.rpc('create_box_invitations_bulk', {
      p_box_id: boxId,
      p_rows: parsed.rows.map(r => ({
        line: r.line,
        email: r.email,
        first_name: r.firstName || null,
        last_name: r.lastName || null,
        plan_id: r.planId,
        next_due_date: r.dueDate,
      })),
    });
    setRunning(false);

    if (rpcError) {
      const refusPlan = planRefusEnClair(rpcError);
      setError(refusPlan ?? (rpcError.message.includes('FORBIDDEN')
        ? 'Vous n’administrez pas cette box.'
        : rpcError.message));
      if (refusPlan) onPlanRefus?.();
      return;
    }
    setReport(data as unknown as BulkReport);
    setParsed(null);
    await onImported();
  }

  return (
    <div aria-disabled={disabled || undefined} className={`bg-ax-surface border border-ax-border rounded-ax-card p-5 space-y-4 ${disabled ? 'opacity-75' : ''}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-bold text-ax-text flex items-center gap-2">
          <FileSpreadsheet size={15} /> Importer mes adhérents (CSV)
        </h2>
        <div className="flex items-center gap-2">
          <button type="button" onClick={downloadTemplate} disabled={disabled}
            className="flex items-center gap-1.5 px-3 py-2 rounded-ax-control border border-ax-border text-xs font-bold text-ax-text-secondary hover:text-ax-text">
            <Download size={13} /> Télécharger le modèle CSV
          </button>
          <button type="button" onClick={() => fileRef.current?.click()} disabled={disabled}
            className="flex items-center gap-1.5 px-3 py-2 rounded-ax-control bg-ax-text text-ax-background text-xs font-bold">
            <Upload size={13} /> Choisir un fichier
          </button>
          <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden" disabled={disabled}
            onChange={e => { const f = e.target.files?.[0]; if (f) pick(f); }} />
        </div>
      </div>

      <p className="text-xs text-ax-text-muted">
        Colonnes attendues : prénom, nom, e-mail{sansFormule ? '' : ', formule (facultative), prochaine échéance (facultative, JJ/MM/AAAA)'}. {IMPORT_MAX_ROWS} lignes maximum.
        L’import ne crée aucun membre : chaque ligne devient une invitation, que l’adhérent accepte lui-même.
      </p>

      {error && (
        <div className="rounded-ax-control border border-ax-danger bg-ax-danger-soft px-4 py-3 text-sm text-ax-danger">{error}</div>
      )}

      {parsed && (
        <div className="space-y-3">
          <div className="flex items-start justify-between gap-3">
            <p className="text-sm text-ax-text font-bold">
              {fileName} — {countOf(parsed.rows.length, 'ligne lue', 'lignes lues')} :{' '}
              <span className="text-ax-success">{countOf(parsed.ready, 'prête', 'prêtes')}</span>
              {parsed.invalid > 0 && <> · <span className="text-ax-danger">{parsed.invalid} en erreur</span></>}
            </p>
            <button type="button" onClick={reset} aria-label="Fermer" className="shrink-0 p-1 rounded-ax-control text-ax-text-muted hover:text-ax-text hover:bg-ax-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ax-focus focus-visible:ring-offset-2 focus-visible:ring-offset-ax-surface"><X size={16} /></button>
          </div>

          {parsed.fatal ? (
            <div className="rounded-ax-control border border-ax-danger bg-ax-danger-soft px-4 py-3 text-sm text-ax-danger">{parsed.fatal}</div>
          ) : (
            <>
              <div className="max-h-72 overflow-auto rounded-ax-control border border-ax-border">
                <table className="w-full text-xs">
                  <thead className="bg-ax-surface-secondary text-ax-text-secondary sticky top-0">
                    <tr>
                      <th className="text-left px-3 py-2 font-bold">Ligne</th>
                      <th className="text-left px-3 py-2 font-bold">Adhérent</th>
                      <th className="text-left px-3 py-2 font-bold">E-mail</th>
                      {!sansFormule && <th className="text-left px-3 py-2 font-bold">Formule</th>}
                      {!sansFormule && <th className="text-left px-3 py-2 font-bold">Échéance</th>}
                      <th className="text-left px-3 py-2 font-bold">État</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parsed.rows.map(r => (
                      <tr key={r.line} className="border-t border-ax-border">
                        <td className="px-3 py-1.5 text-ax-text-muted">{r.line}</td>
                        <td className="px-3 py-1.5 text-ax-text-secondary">{[r.firstName, r.lastName].filter(Boolean).join(' ') || '—'}</td>
                        <td className="px-3 py-1.5 text-ax-text-secondary">{r.email || '—'}</td>
                        {!sansFormule && <td className="px-3 py-1.5 text-ax-text-muted">{r.planLabel || 'Sans formule'}</td>}
                        {!sansFormule && (
                        <td className="px-3 py-1.5 text-ax-text-muted whitespace-nowrap">
                          {r.dueDate ? parisDate(r.dueDate, { day: '2-digit', month: '2-digit', year: 'numeric' }) : '—'}
                        </td>
                        )}
                        <td className={`px-3 py-1.5 ${r.error ? 'text-ax-danger' : 'text-ax-success'}`}>
                          {r.error ?? 'Prête'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <button type="button" onClick={confirm} disabled={running || parsed.ready === 0}
                className="flex items-center gap-2 px-4 py-2.5 rounded-ax-control bg-ax-text text-ax-background text-sm font-bold disabled:opacity-40">
                {running ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />}
                Créer {countOf(parsed.ready, 'invitation', 'invitations')}
              </button>
              <p className="text-xs text-ax-text-muted">
                Les lignes en erreur sont envoyées telles quelles : le serveur les refuse une par une, elles ne bloquent pas les autres.
              </p>
            </>
          )}
        </div>
      )}

      {report && (
        <div className="space-y-3">
          <div className="flex items-start justify-between gap-3">
            <p className="text-sm text-ax-text font-bold">
              {countOf(report.total, 'ligne traitée', 'lignes traitées')} : <span className="text-ax-success">{countOf(report.created, 'créée', 'créées')}</span> ·{' '}
              <span className="text-ax-text-secondary">{countOf(report.ignored, 'ignorée', 'ignorées')}</span> ·{' '}
              <span className="text-ax-danger">{countOf(report.refused, 'refusée', 'refusées')}</span>
            </p>
            <button type="button" onClick={reset} aria-label="Fermer" className="shrink-0 p-1 rounded-ax-control text-ax-text-muted hover:text-ax-text hover:bg-ax-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ax-focus focus-visible:ring-offset-2 focus-visible:ring-offset-ax-surface"><X size={16} /></button>
          </div>
          <div className="max-h-72 overflow-auto rounded-ax-control border border-ax-border">
            <table className="w-full text-xs">
              <tbody>
                {report.results.map(r => (
                  <tr key={r.line} className="border-t border-ax-border">
                    <td className="px-3 py-1.5 text-ax-text-muted w-12">{r.line}</td>
                    <td className="px-3 py-1.5 text-ax-text-secondary">{r.email}</td>
                    <td className={`px-3 py-1.5 ${VERDICT_CLS[r.verdict] ?? 'text-ax-text-secondary'}`}>
                      {verdictLabel(r.verdict, r.reason)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-ax-text-muted">
            Les invitations créées apparaissent dans la liste ci-dessous : le lien et le QR s’y récupèrent, e-mail envoyé ou non.
          </p>
        </div>
      )}
    </div>
  );
}
