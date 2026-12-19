import { useState } from 'react';
import { Save, Trash2, MapPin } from 'lucide-react';
import {
  readTracks,
  saveTrack,
  trackKey,
  validateTrack,
  type TrackModel,
  type Turn,
} from '../telemetry/trackModel';

export function TrackSketch({
  track,
  start,
  end,
  select,
  marker,
}: {
  track: TrackModel;
  start: number;
  end: number;
  select?: (i: number) => void;
  marker?: number;
}) {
  const line = track.centerline;
  const xs = line.map((p) => p.x),
    ys = line.map((p) => -p.y);
  const x = Math.min(...xs),
    y = Math.min(...ys);
  const w = Math.max(10, Math.max(...xs) - x),
    h = Math.max(10, Math.max(...ys) - y);
  const scale = Math.max(w / 365, h / 210);
  const unit = (a: number) => a / scale;
  const position = (s: number) =>
    line[Math.max(0, Math.min(line.length - 1, Math.round(s * 2)))] ?? line[0];
  const path = (from: number, to: number) =>
    line
      .filter((p) => p.s >= from && p.s <= to)
      .map((p) => unit(p.x - x) + ',' + unit(-p.y - y))
      .join(' ');
  return (
    <svg
      viewBox={[-24, -24, unit(w) + 48, unit(h) + 48].join(' ')}
      role="img"
      aria-label="赛道及当前分析范围"
      className="h-56 w-full"
    >
      <g strokeLinejoin="round" strokeLinecap="round" fill="none">
        <polyline points={path(0, Infinity)} stroke="#34455e" strokeWidth={9} />
        <polyline points={path(0, Infinity)} stroke="#92a2ba" strokeWidth={1.5} />
        <polyline points={path(start, end)} stroke="#efb164" strokeWidth={5} />
      </g>
      {track.splits.map((s, i) => {
        const p = position(s);
        return (
          <rect
            key={i}
            x={unit(p.x - x) - 4}
            y={unit(-p.y - y) - 4}
            width="8"
            height="8"
            fill="#7cb9ec"
            stroke="#020617"
          />
        );
      })}
      {track.turns.map((c, i) => {
        const p = position(c.apexS);
        const active = c.apexS >= start && c.apexS <= end;
        return (
          <g
            key={c.id}
            onClick={() => select?.(i)}
            className={select ? 'cursor-pointer' : ''}
            transform={'translate(' + unit(p.x - x) + ' ' + unit(-p.y - y) + ')'}
          >
            <title>{c.name}</title>
            <circle
              r="10.5"
              stroke={active ? '#efb164' : '#64748b'}
              fill={active ? '#efb164' : '#0f172a'}
            />
            <text
              textAnchor="middle"
              y="3.5"
              fontSize="10"
              fontWeight="700"
              fill={active ? '#0f172a' : '#e2e8f0'}
            >
              {c.id}
            </text>
          </g>
        );
      })}
      <g transform={'translate(' + unit(line[0].x - x) + ' ' + unit(-line[0].y - y) + ')'}>
        <path d="M0 4 V-16 H13 V-6 H0" fill="#f8fafc" stroke="white" strokeWidth="1.5" />
      </g>
      {marker !== undefined && (
        <circle
          cx={unit(position(marker).x - x)}
          cy={unit(-position(marker).y - y)}
          r="5"
          fill="#efb164"
          stroke="white"
          strokeWidth="2"
        />
      )}
    </svg>
  );
}

function library() {
  try {
    return { list: readTracks(), error: '' };
  } catch {
    return { list: [], error: '无法读取本机模板，请检查浏览器本地存储。' };
  }
}

export function SavedGates({ apply }: { apply: (track: TrackModel) => void }) {
  const [{ list }] = useState(library);
  if (!list.length) return null;
  return (
    <div className="race-panel">
      <h3>尝试本机模板的计时线</h3>
      <div className="mt-2 flex flex-wrap gap-2">
        {list.map((t) => (
          <button key={t.name} onClick={() => apply(t)}>
            {t.name}
          </button>
        ))}
      </div>
    </div>
  );
}

function rename(turn: Turn, index: number, patch: Partial<Turn> = {}): Turn {
  const id = 'T' + (index + 1);
  const direction = patch.direction ?? turn.direction;
  const labels = { left: '左弯', right: '右弯', chicane: 'S弯' };
  const automatic = !turn.id || turn.name === turn.id + ' ' + labels[turn.direction];
  const name = automatic ? id + ' ' + labels[direction] : turn.name;
  return { ...turn, id, name, ...patch };
}

export function TrackEditor({
  track,
  apply,
  active,
}: {
  track: TrackModel;
  apply: (track?: TrackModel) => void;
  active: boolean;
}) {
  const [{ list, error }, setList] = useState(library);
  const [draft, setDraft] = useState(track);
  const [name, setName] = useState(active ? track.name + ' 副本' : '');
  const [splitText, setSplitText] = useState(track.splits.join(', '));
  const [index, setIndex] = useState(0);
  const [message, setMessage] = useState('');
  const [deleting, setDeleting] = useState('');
  const turn = draft.turns[index];
  const length = track.centerline.at(-1)!.s;
  const splits = splitText.trim()
    ? splitText
        .trim()
        .split(/[,，\s]+/)
        .map(Number)
    : [];
  const next = { ...draft, name: name.trim() || draft.name, splits };
  const update = (patch: Partial<Turn>) =>
    setDraft({
      ...draft,
      turns: draft.turns.map((c, i) => (i === index ? rename(c, i, patch) : c)),
    });
  const submit = (save: boolean) => {
    try {
      if (save && !name.trim()) throw new Error('请填写模板名称。');
      validateTrack(next);
      if (save) {
        saveTrack(next);
        setList(library());
      }
      apply(next);
      setMessage(save ? '已保存并应用。' : '已应用到本场。');
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '无法保存模板。');
    }
  };
  const add = () => {
    try {
      validateTrack(draft);
    } catch {
      setMessage('请先补全现有弯道名称和位置。');
      return;
    }
    const ends = [0, ...draft.turns.map((c) => c.exitS)];
    const spaces = ends
      .map((s, i) => ({ s, i, gap: (draft.turns[i]?.entryS ?? length) - s }))
      .sort((a, b) => b.gap - a.gap);
    const { s, i, gap } = spaces[0];
    if (gap < 5) {
      setMessage('请先缩短现有弯段，留出 5 m 以上的空位。');
      return;
    }
    const turns = [...draft.turns];
    const mid = Math.round((s + gap / 2) * 2) / 2;
    const span = Math.min(12, Math.floor(gap / 2));
    turns.splice(i, 0, {
      id: '',
      name: '新弯道',
      entryS: mid - span,
      apexS: mid,
      exitS: mid + span,
      direction: 'left',
    });
    setDraft({ ...draft, turns: turns.map((t, k) => rename(t, k)) });
    setIndex(i);
  };
  const remove = () => {
    const turns = draft.turns.filter((_, i) => i !== index).map((c, i) => rename(c, i));
    setDraft({ ...draft, turns });
    setIndex(0);
  };
  return (
    <section className="race-panel">
      <div className="race-head">
        <h3>
          <MapPin size={16} />
          赛道模板
        </h3>
        <button onClick={() => apply()}>恢复自动识别</button>
      </div>
      <div className="race-grid mt-4">
        <div>
          <TrackSketch
            track={{ ...draft, splits: splits.filter(Number.isFinite) }}
            start={turn?.entryS ?? 0}
            end={turn?.exitS ?? 0}
            select={setIndex}
          />
          <p>
            白旗为起终点，蓝点为分段线。距离轴长 {length.toFixed(1)} m，路径取自 {track.lapCount}{' '}
            个有效圈。更改计时线请返回走线工作台。
          </p>
        </div>
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <label className="flex-1">
              模板名
              <input
                maxLength={60}
                placeholder="例如 俱乐部赛道 · 顺时针"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="flex-1">
              分段点（m，逗号分隔）
              <input value={splitText} onChange={(e) => setSplitText(e.target.value)} />
            </label>
          </div>
          <div className="race-head">
            <div className="flex flex-wrap gap-1">
              {draft.turns.map((c, i) => (
                <button key={c.id} aria-pressed={i === index} onClick={() => setIndex(i)}>
                  {c.id}
                </button>
              ))}
              <button onClick={add}>＋ 添加弯道</button>
            </div>
            {turn && (
              <button aria-label="删除当前弯道" onClick={remove}>
                <Trash2 size={14} />
              </button>
            )}
          </div>
          {turn && (
            <>
              <div className="flex gap-2">
                <label className="flex-1">
                  弯道名称
                  <input
                    maxLength={40}
                    value={turn.name}
                    onChange={(e) => update({ name: e.target.value })}
                  />
                </label>
                <label>
                  弯型
                  <select
                    value={turn.direction}
                    onChange={(e) => update({ direction: e.target.value as Turn['direction'] })}
                  >
                    <option value="left">左弯</option>
                    <option value="right">右弯</option>
                    <option value="chicane">S 弯</option>
                  </select>
                </label>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {(['entryS', 'apexS', 'exitS'] as const).map((key, k) => (
                  <label key={key}>
                    {['入口', '弯心', '出口'][k]}（m）
                    <input
                      type="number"
                      min="0"
                      max={length}
                      step="0.5"
                      value={Number.isFinite(turn[key]) ? turn[key] : ''}
                      onChange={(e) => update({ [key]: e.target.valueAsNumber })}
                    />
                  </label>
                ))}
              </div>
            </>
          )}
          <p>
            弯道位置按 0.5 m
            网格设置。应用后整场按新边界重算。模板保存在当前浏览器，含赛道坐标，不含原始日志。
          </p>
          <div className="race-head">
            <button onClick={() => submit(false)}>仅应用到本场</button>
            <button className="race-primary" onClick={() => submit(true)}>
              <Save size={14} />
              保存并应用
            </button>
          </div>
          {(message || error) && (
            <div role="status" className="text-amber-300">
              {message || error}
            </div>
          )}
        </div>
      </div>
      <div className="mt-4 border-t border-slate-800 pt-3">
        <h3>本机模板 · {list.length}</h3>
        {list.map((t) => (
          <div key={t.name} className="race-head mt-3">
            <span>
              {t.name} · {Math.round(t.centerline.at(-1)!.s)} m · {t.turns.length} 弯
            </span>
            <div className="flex gap-2">
              <button onClick={() => apply(t)}>加载模板</button>
              <button
                onClick={() => {
                  if (deleting !== t.name) {
                    setDeleting(t.name);
                    return;
                  }
                  try {
                    localStorage.setItem(
                      trackKey,
                      JSON.stringify(readTracks().filter((m) => m.name !== t.name)),
                    );
                    setList(library());
                    setDeleting('');
                  } catch {
                    setMessage('无法删除模板。');
                  }
                }}
              >
                {deleting === t.name ? '确认删除' : '删除'}
              </button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
