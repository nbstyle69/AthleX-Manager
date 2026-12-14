'use client';

import { useState, useRef } from 'react';
import { planRefusEnClair } from '@/lib/planRefus';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { Loader2, Upload, ImageIcon, Trash2, Lock } from 'lucide-react';
import { fromDateInput } from '@/lib/datetime';
import {
  MAX_PARTICIPANTS_MAX, MAX_PARTICIPANTS_MIN, initialTournamentForm, maxParticipantsError, parseMaxParticipants,
  statusEditable, tournamentUpdatePayload,
} from '@/lib/tournamentForm';
import { useConfirmDialog } from '@/components/ui/confirm-dialog';
import { ERROR_TITLE, INPUT_TITLE } from '@/lib/confirmDialog';
import { REGISTRATIONS_LABEL, START_DATE_HINT, registrationsHint } from '@/lib/tournaments/registrations';
import { tournamentRefusal } from '@/lib/tournaments/refusals';
import { THIRD_PLACE_LOCKED_HINT } from '@/lib/tournaments/bracketRounds';

const LEVELS = ['scaled','inter','rx','rx+','gx','pro'];
// Must stay aligned with tournaments_status_check (open | active | completed).
const STATUSES = [
  { value: 'open',   label: 'Inscriptions ouvertes' },
  { value: 'active', label: 'En cours' },
];

// Ordre d'affichage : tous les formats existent toujours à l'écran, seuls les
// formats non inclus dans le plan sont désactivés.
const ALL_FORMATS = ['simple', 'bracket', 'swiss', 'league_div'];

const FORMAT_META: Record<string, { label: string; desc: string }> = {
  simple:     { label: 'Classique',           desc: 'Classement par points cumulés sur les WODs.' },
  bracket:    { label: 'Bracket (élimination simple)', desc: 'Tableau à élimination directe. Le perdant est éliminé.' },
  swiss:      { label: 'Swiss (double élimination)',   desc: 'Winner Bracket + Loser Bracket. Le champion WB choisit le WOD de la grande finale.' },
  league_div: { label: 'Ligue avec divisions',         desc: 'Plusieurs divisions avec promotion/relégation en fin de saison.' },
};

interface Props {
  boxId: string;
  initial?: any;
  allowedFormats?: string[];
  /** Formats que le plan de la box n'inclut pas (#482) : grisés, avec le plan qui les ouvre. */
  planLockedFormats?: string[];
  /** Modification : demi-finales avancées, l'option « Petite finale » ne change plus. */
  thirdPlaceLocked?: boolean;
}

export default function TournamentForm({ boxId, initial, allowedFormats = ['simple'], planLockedFormats = [], thirdPlaceLocked = false }: Props) {
  const { dialog, inform } = useConfirmDialog();
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [bannerUrl, setBannerUrl] = useState<string | null>(initial?.banner_url ?? null);
  const [error, setError]   = useState<string | null>(null);
  const errorRef = useRef<HTMLDivElement>(null);

  function fail(message: string) {
    setError(message);
    setSaving(false);
    requestAnimationFrame(() => errorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  }
  // Valeurs d'ouverture du formulaire, gardées pour comparer à l'enregistrement :
  // une modification n'envoie que ce qui a changé (lib/tournamentForm.ts).
  const [start] = useState(() => initialTournamentForm(initial, allowedFormats));
  const [form, setForm] = useState(start);

  // Divisions config (only for league_div, only at create time)
  const [divisions, setDivisions] = useState<Array<{ name: string; max_members: number; promote_count: number; relegate_count: number }>>(
    initial ? [] : [
      { name: 'D1', max_members: 16, promote_count: 0, relegate_count: 3 },
      { name: 'D2', max_members: 16, promote_count: 3, relegate_count: 3 },
      { name: 'D3', max_members: 16, promote_count: 3, relegate_count: 0 },
    ]
  );

  const set = (k: string, v: any) => setForm(f => ({ ...f, [k]: v }));
  const maxRef = useRef<HTMLInputElement>(null);
  const maxError = maxParticipantsError(form.max_participants);

  // Statut en modification : la liste n'est proposée qu'à un tournoi ouvert
  // (ouvert → en cours). En cours ou clôturé : affiché en lecture seule ; la
  // clôture et la réouverture passent par leurs boutons dédiés, pas par ici.
  const statusLocked = !!initial && !statusEditable(start.status);
  const statusLabel = start.status === 'completed' ? 'Clôturé'
    : STATUSES.find(s => s.value === start.status)?.label ?? start.status;

  async function handleImageUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      inform({ kind: 'info', title: INPUT_TITLE, body: 'Veuillez sélectionner une image (PNG, JPG, WEBP).' });
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      inform({ kind: 'info', title: INPUT_TITLE, body: "L'image ne doit pas dépasser 2 Mo." });
      return;
    }
    setUploading(true);
    const supabase = createClient();
    const ext = file.name.split('.').pop() ?? 'png';
    const path = `${boxId}/${Date.now()}.${ext}`;
    const { error: uploadError } = await supabase.storage
      .from('tournament-banners')
      .upload(path, file, { upsert: true, contentType: file.type });
    if (uploadError) {
      inform({ kind: 'error', title: ERROR_TITLE, body: `Erreur upload: ${uploadError.message}` });
      setUploading(false);
      return;
    }
    const { data: urlData } = supabase.storage
      .from('tournament-banners')
      .getPublicUrl(path);
    setBannerUrl(urlData.publicUrl + '?t=' + Date.now());
    setUploading(false);
  }

  function handleRemoveImage() {
    setBannerUrl(null);
    if (fileRef.current) fileRef.current.value = '';
  }

  async function handleSubmit(e: React.FormEvent, publish = false) {
    e.preventDefault();
    // Jamais de NaN ni de champ vide envoyé : la base exige un maximum.
    if (maxError) { maxRef.current?.focus(); return; }
    setSaving(true);
    setError(null);
    const supabase = createClient();
    if (initial?.id) {
      // Modification : champs changés seulement, jamais le format ; « Publier »
      // n'y force plus le statut (lib/tournamentForm.ts).
      const update = tournamentUpdatePayload(start, form, {
        boxId, bannerUrl, initialBannerUrl: initial?.banner_url ?? null,
      });
      const { error: err } = await supabase.from('tournaments').update(update).eq('id', initial.id);
      setSaving(false);
      if (err) { fail(planRefusEnClair(err) ?? tournamentRefusal(err.message, err.code)); return; }
      router.push(`/tournaments/${initial.id}`);
      router.refresh();
      return;
    }
    const payload  = {
      ...form,
      box_id:     boxId,
      status:     publish ? 'open' : form.status,
      // La petite finale n'existe qu'en élimination simple.
      third_place_match: form.format === 'bracket' && form.third_place_match,
      banner_url: bannerUrl,
      // Empty date fields must be sent as null: '' is rejected by Postgres and
      // takes the whole UPDATE down with it (status included).
      start_date: fromDateInput(form.start_date),
      end_date:   form.end_date || null,
    };
    const { data, error: err } = await supabase.from('tournaments').insert(payload).select('id').single();
    if (err) { fail(planRefusEnClair(err) ?? tournamentRefusal(err.message, err.code)); return; }
    // Bootstrap divisions for league_div
    if (form.format === 'league_div' && divisions.length > 0) {
      const rows = divisions.map((d, idx) => ({
        tournament_id:  data.id,
        name:           d.name,
        level:          idx + 1,
        max_members:    d.max_members,
        promote_count:  d.promote_count,
        relegate_count: d.relegate_count,
      }));
      const { error: dErr } = await supabase.from('tournament_divisions').insert(rows);
      if (dErr) { fail(`Tournoi créé mais divisions: ${dErr.message}`); return; }
    }
    setSaving(false);
    router.push(`/tournaments/${data.id}/wods`);
  }

  const inp = 'w-full bg-white/5 border border-white/10 rounded-xl px-4 py-3 text-sm text-white placeholder:text-gray-600 focus:outline-none focus:border-white transition-colors';
  const lbl = 'block text-xs font-semibold text-gray-400 mb-1.5 uppercase tracking-wider';

  return (
    <form onSubmit={handleSubmit} className="space-y-8">
      {dialog}
      <div ref={errorRef}>
        {error && (
          <div className="bg-red-500/10 border border-red-500/20 rounded-xl px-4 py-3 text-sm text-red-400">
            <span className="font-bold">Enregistrement refusé — </span>{error}
          </div>
        )}
      </div>

      {/* Format */}
      {!initial && (
        <div className="bg-[#111111] border border-white/8 rounded-2xl p-6 space-y-4">
          <h2 className="text-sm font-bold text-white uppercase tracking-wider">Format du tournoi</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {ALL_FORMATS.map(fmt => {
              const meta = FORMAT_META[fmt] ?? { label: fmt, desc: '' };
              const locked = !allowedFormats.includes(fmt);
              const active = form.format === fmt;
              return (
                <button key={fmt} type="button" disabled={locked}
                  onClick={() => set('format', fmt)}
                  title={locked ? (planLockedFormats.includes(fmt) ? 'Réservé au plan Box' : 'Contacte-nous pour l’activer') : undefined}
                  className={`text-left rounded-xl border p-4 transition-colors ${
                    locked  ? 'border-white/5 bg-white/[0.01] opacity-50 cursor-not-allowed'
                    : active ? 'border-white bg-white/10'
                             : 'border-white/10 hover:border-white/20 bg-white/[0.02]'
                  }`}>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-white">{meta.label}</span>
                    {locked && <Lock size={13} className="text-gray-500 shrink-0" />}
                  </div>
                  <div className="text-xs text-gray-400 mt-1">{meta.desc}</div>
                  {locked && (
                    <div className="text-[11px] font-semibold text-gray-500 mt-2">Contacte-nous pour l’activer</div>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Format, en modification : lecture seule. Il ne se change qu'à la création. */}
      {initial && (
        <div className="bg-[#111111] border border-white/8 rounded-2xl p-6 space-y-4" data-testid="format-lecture-seule">
          <h2 className="text-sm font-bold text-white uppercase tracking-wider">Format du tournoi</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div aria-readonly="true" className="text-left rounded-xl border p-4 border-white bg-white/10">
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold text-white">{(FORMAT_META[initial.format] ?? { label: initial.format }).label}</span>
              </div>
              <div className="text-xs text-gray-400 mt-1">{FORMAT_META[initial.format]?.desc ?? ''}</div>
            </div>
          </div>
        </div>
      )}

      {/* Section générale */}
      <div className="bg-[#111111] border border-white/8 rounded-2xl p-6 space-y-5">
        <h2 className="text-sm font-bold text-white uppercase tracking-wider">Informations générales</h2>
        <div>
          <label className={lbl}>Nom du tournoi *</label>
          <input className={inp} value={form.name} onChange={e => set('name', e.target.value)} placeholder="Open Spring 2025" required />
        </div>
        <div>
          <label className={lbl}>Description</label>
          <textarea className={`${inp} min-h-[80px] resize-y`} value={form.description} onChange={e => set('description', e.target.value)} placeholder="Présentation du tournoi..." />
        </div>
        {/* Image du tournoi */}
        <div>
          <label className={lbl}>Image du tournoi</label>
          <input ref={fileRef} type="file" accept="image/*" onChange={handleImageUpload} className="hidden" />
          {bannerUrl ? (
            <div className="relative group">
              <img src={bannerUrl} alt="Banner" className="w-full h-48 object-cover rounded-xl border border-white/10" />
              <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity rounded-xl flex items-center justify-center gap-3">
                <button type="button" onClick={() => fileRef.current?.click()}
                  className="flex items-center gap-2 bg-white/20 hover:bg-white/30 text-white text-xs font-bold px-4 py-2 rounded-lg transition-colors">
                  <Upload size={14} /> Changer
                </button>
                <button type="button" onClick={handleRemoveImage}
                  className="flex items-center gap-2 bg-red-500/20 hover:bg-red-500/30 text-red-400 text-xs font-bold px-4 py-2 rounded-lg transition-colors">
                  <Trash2 size={14} /> Supprimer
                </button>
              </div>
            </div>
          ) : (
            <button type="button" onClick={() => fileRef.current?.click()} disabled={uploading}
              className="w-full h-36 border-2 border-dashed border-white/10 hover:border-white/40 rounded-xl flex flex-col items-center justify-center gap-2 transition-colors">
              {uploading ? (
                <Loader2 size={24} className="text-white animate-spin" />
              ) : (
                <>
                  <ImageIcon size={28} className="text-gray-600" />
                  <span className="text-xs text-gray-500 font-semibold">Cliquer pour ajouter une image</span>
                  <span className="text-[10px] text-gray-600">PNG, JPG, WEBP · Max 2 Mo</span>
                </>
              )}
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className={lbl}>Niveau requis</label>
            <select className={inp} value={form.level} onChange={e => set('level', e.target.value)}>
              {LEVELS.map(l => <option key={l} value={l} className="text-black">{l.toUpperCase()}</option>)}
            </select>
          </div>
          <div>
            <label className={lbl}>Statut</label>
            {statusLocked ? (
              <div className={inp} aria-readonly="true" data-testid="statut-lecture-seule">{statusLabel}</div>
            ) : (
              <select className={inp} value={form.status} onChange={e => set('status', e.target.value)}>
                {STATUSES.map(s => <option key={s.value} value={s.value} className="text-black">{s.label}</option>)}
              </select>
            )}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className={lbl}>Date de début</label>
            <input type="date" className={inp} value={form.start_date} onChange={e => set('start_date', e.target.value)} aria-describedby="aide-date-debut" />
            <p id="aide-date-debut" className="text-xs text-ax-text-secondary mt-1.5">{START_DATE_HINT}</p>
          </div>
          <div>
            <label className={lbl}>Date de fin</label>
            <input type="date" className={inp} value={form.end_date} onChange={e => set('end_date', e.target.value)} />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="max-participants" className={lbl}>Max participants</label>
            <input id="max-participants" ref={maxRef} type="number" inputMode="numeric" step={1}
              min={MAX_PARTICIPANTS_MIN} max={MAX_PARTICIPANTS_MAX} required className={inp}
              value={form.max_participants ?? ''} onChange={e => set('max_participants', parseMaxParticipants(e.target.value))}
              aria-invalid={!!maxError} aria-describedby={maxError ? 'erreur-max-participants' : undefined}
              data-testid="max-participants" />
            {maxError && <p id="erreur-max-participants" role="alert" className="text-xs text-ax-danger mt-1.5">{maxError}</p>}
          </div>
          <div>
            <label className={lbl}>Récompense (optionnel)</label>
            <input className={inp} value={form.prize} onChange={e => set('prize', e.target.value)} placeholder="🏆 Médaille + Badge Elite" />
          </div>
        </div>
        <label className="flex items-center gap-3 cursor-pointer">
          <input type="checkbox" checked={form.require_video_proof}
            onChange={e => set('require_video_proof', e.target.checked)}
            className="w-4 h-4 accent-white" />
          <span className="text-sm text-gray-300">Exiger une preuve vidéo pour valider les scores</span>
        </label>
        {/* Inscriptions pendant le tournoi (athlex-app PR 10) : modifiable après le démarrage. */}
        <div>
          <label className="flex items-center gap-3 cursor-pointer">
            <input type="checkbox" checked={form.registrations_open_during_tournament}
              onChange={e => set('registrations_open_during_tournament', e.target.checked)}
              aria-describedby="aide-inscriptions" data-testid="case-inscriptions-ouvertes"
              className="w-4 h-4 accent-white" />
            <span className="text-sm text-ax-text">{REGISTRATIONS_LABEL}</span>
          </label>
          <p id="aide-inscriptions" className="text-xs text-ax-text-secondary mt-1.5 ml-7">{registrationsHint(initial?.format ?? form.format)}</p>
        </div>
        {/* Petite finale (athlex-app #356) : élimination simple seulement ; figée dès la finale créée. */}
        {(initial?.format ?? form.format) === 'bracket' && (
          <div>
            <label className={`flex items-center gap-3 ${thirdPlaceLocked ? 'cursor-not-allowed' : 'cursor-pointer'}`}>
              <input type="checkbox" checked={form.third_place_match} disabled={thirdPlaceLocked}
                onChange={e => set('third_place_match', e.target.checked)}
                aria-describedby="aide-petite-finale" data-testid="case-petite-finale"
                className="w-4 h-4 accent-white disabled:opacity-50" />
              <span className="text-sm text-ax-text">Petite finale (3e place)</span>
            </label>
            <p id="aide-petite-finale" className="text-xs text-ax-text-secondary mt-1.5 ml-7">
              {thirdPlaceLocked
                ? THIRD_PLACE_LOCKED_HINT
                : 'Les deux perdants des demi-finales jouent pour la 3e place. Le match est créé avec la finale, et doit être joué avant la clôture.'}
            </p>
          </div>
        )}
      </div>

      {/* Divisions (league_div uniquement) */}
      {!initial && form.format === 'league_div' && (
        <div className="bg-[#111111] border border-white/8 rounded-2xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-white uppercase tracking-wider">Divisions</h2>
            <button type="button"
              onClick={() => setDivisions(d => [...d, { name: `D${d.length + 1}`, max_members: 16, promote_count: 3, relegate_count: 3 }])}
              className="text-xs font-semibold text-white hover:text-[#e0b730]">+ Ajouter une division</button>
          </div>
          <p className="text-xs text-gray-500">La D1 est la division supérieure. Les promus montent (level - 1), les relégués descendent (level + 1).</p>
          <div className="space-y-2">
            {divisions.map((d, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2 items-center bg-white/[0.02] border border-white/10 rounded-xl p-3">
                <div className="col-span-1 text-xs font-bold text-gray-500">#{idx + 1}</div>
                <input className={`${inp} col-span-3`} value={d.name}
                  onChange={e => setDivisions(arr => arr.map((x, i) => i === idx ? { ...x, name: e.target.value } : x))}
                  placeholder="Nom" />
                <div className="col-span-2">
                  <div className="text-[10px] text-gray-500 uppercase mb-1">Max</div>
                  <input type="number" min={2} className={inp} value={d.max_members}
                    onChange={e => setDivisions(arr => arr.map((x, i) => i === idx ? { ...x, max_members: parseInt(e.target.value) || 0 } : x))} />
                </div>
                <div className="col-span-2">
                  <div className="text-[10px] text-gray-500 uppercase mb-1">Promus ↑</div>
                  <input type="number" min={0} className={inp} value={d.promote_count} disabled={idx === 0}
                    onChange={e => setDivisions(arr => arr.map((x, i) => i === idx ? { ...x, promote_count: parseInt(e.target.value) || 0 } : x))} />
                </div>
                <div className="col-span-2">
                  <div className="text-[10px] text-gray-500 uppercase mb-1">Relégués ↓</div>
                  <input type="number" min={0} className={inp} value={d.relegate_count} disabled={idx === divisions.length - 1}
                    onChange={e => setDivisions(arr => arr.map((x, i) => i === idx ? { ...x, relegate_count: parseInt(e.target.value) || 0 } : x))} />
                </div>
                <div className="col-span-2 flex justify-end">
                  <button type="button" disabled={divisions.length <= 1}
                    onClick={() => setDivisions(arr => arr.filter((_, i) => i !== idx))}
                    className="text-xs text-red-400 hover:text-red-300 disabled:opacity-40">Supprimer</button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Règlement */}
      <div className="bg-[#111111] border border-white/8 rounded-2xl p-6 space-y-5">
        <h2 className="text-sm font-bold text-white uppercase tracking-wider">Règlement</h2>
        <textarea
          className={`${inp} min-h-[160px] font-mono text-xs resize-y`}
          value={form.rules} onChange={e => set('rules', e.target.value)}
          placeholder="Règlement du tournoi..."
        />
      </div>

      {/* Actions */}
      <div className="flex items-center justify-end gap-3">
        <button type="button" onClick={() => router.back()}
          className="px-5 py-2.5 rounded-xl text-sm font-semibold text-gray-400 hover:text-white border border-white/10 hover:border-white/20 transition-colors">
          Annuler
        </button>
        <button type="submit" disabled={saving}
          className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-bold bg-white/10 hover:bg-white/15 text-white disabled:opacity-60 transition-colors">
          {saving && <Loader2 size={14} className="animate-spin" />}
          Enregistrer
        </button>
        {/* « Publier » à la création seulement (il y ouvre les inscriptions) : en
            modification il ne changerait rien de plus qu'« Enregistrer ». */}
        {!initial && (
          <button type="button" disabled={saving} onClick={(e) => handleSubmit(e as any, true)}
            className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-bold bg-white hover:bg-white text-[#0A0A0A] disabled:opacity-60 transition-colors">
            {saving && <Loader2 size={14} className="animate-spin" />}
            Publier
          </button>
        )}
      </div>
    </form>
  );
}
