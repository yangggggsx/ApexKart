import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  Download,
  MapPin,
  MousePointerClick,
  Plus,
  Save,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  aiRefineTurnOnCenterline,
  parseTrackBundle,
  readTracks,
  saveTrack,
  serializeTrackBundle,
  trackKey,
  upsertTrack,
  validateTrack,
  type TrackModel,
  type Turn,
} from '../telemetry/trackModel';
import {
  loadSatelliteOffset,
  loadSatelliteProvider,
  saveSatelliteOffset,
  saveSatelliteProvider,
} from '../telemetry/satelliteTiles';

type HandleKind = 'entryS' | 'apexS' | 'exitS';

export function TrackSketch({
  track,
  start,
  end,
  select,
  marker,
  activeTurn,
  addingMode = false,
  onDragHandle,
  onAddDragFinish,
}: {
  track: TrackModel;
  start: number;
  end: number;
  select?: (i: number) => void;
  marker?: number;
  activeTurn?: Turn;
  addingMode?: boolean;
  onDragHandle?: (kind: HandleKind, s: number) => void;
  onAddDragFinish?: (startS: number, endS: number) => void;
}) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [draggingHandle, setDraggingHandle] = useState<HandleKind | null>(null);
  const [addDrag, setAddDrag] = useState<{ startS: number; endS: number } | null>(null);

  const line = track.centerline;
  const xs = line.map((p) => p.x);
  const ys = line.map((p) => -p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  const w = Math.max(10, Math.max(...xs) - x);
  const h = Math.max(10, Math.max(...ys) - y);
  const scale = Math.max(w / 365, h / 210);
  const unit = (a: number) => a / scale;
  const vbX = -26;
  const vbY = -26;
  const vbW = unit(w) + 52;
  const vbH = unit(h) + 52;

  const position = (s: number) =>
    line[Math.max(0, Math.min(line.length - 1, Math.round(s * 2)))] ?? line[0];

  const path = (from: number, to: number) =>
    line
      .filter((p) => p.s >= from && p.s <= to)
      .map((p) => unit(p.x - x) + ',' + unit(-p.y - y))
      .join(' ');

  // Project client pointer coordinates onto the nearest station on centerline (0.5m grid)
  const pointerToStationS = (e: ReactPointerEvent<SVGSVGElement>, nearS?: number): number | null => {
    const svg = svgRef.current;
    if (!svg || line.length === 0) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    // Account for SVG preserveAspectRatio="xMidYMid meet"
    const sRatio = Math.min(rect.width / vbW, rect.height / vbH);
    const drawnW = vbW * sRatio;
    const drawnH = vbH * sRatio;
    const offX = (rect.width - drawnW) * 0.5;
    const offY = (rect.height - drawnH) * 0.5;
    const svgX = vbX + (e.clientX - rect.left - offX) / sRatio;
    const svgY = vbY + (e.clientY - rect.top - offY) / sRatio;
    const wx = x + svgX * scale;
    const wy = -(y + svgY * scale);

    let bestS = line[0].s;
    let bestScore = Infinity;
    for (let i = 0; i < line.length; i++) {
      const p = line[i];
      const d2 = (p.x - wx) ** 2 + (p.y - wy) ** 2;
      // When dragging an existing handle near a crossover/tight hairpin, add tiny locality bias
      const bias = nearS !== undefined ? Math.min(400, Math.abs(p.s - nearS)) * 0.04 : 0;
      const score = d2 + bias;
      if (score < bestScore) {
        bestScore = score;
        bestS = p.s;
      }
    }
    return bestS;
  };

  const handleSvgPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!addingMode) return;
    const s = pointerToStationS(e);
    if (s === null) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setAddDrag({ startS: s, endS: s });
  };

  const handleSvgPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (draggingHandle && onDragHandle && activeTurn) {
      const s = pointerToStationS(e, activeTurn[draggingHandle]);
      if (s !== null) onDragHandle(draggingHandle, s);
      return;
    }
    if (addingMode && addDrag) {
      const s = pointerToStationS(e, addDrag.endS);
      if (s !== null) setAddDrag((prev) => (prev ? { ...prev, endS: s } : null));
    }
  };

  const handleSvgPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (draggingHandle) {
      setDraggingHandle(null);
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      return;
    }
    if (addingMode && addDrag) {
      const finished = addDrag;
      setAddDrag(null);
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      onAddDragFinish?.(finished.startS, finished.endS);
    }
  };

  const previewStart = addDrag ? Math.min(addDrag.startS, addDrag.endS) : null;
  const previewEnd = addDrag ? Math.max(addDrag.startS, addDrag.endS) : null;

  return (
    <svg
      ref={svgRef}
      viewBox={[vbX, vbY, vbW, vbH].join(' ')}
      role="img"
      aria-label="赛道及当前分析范围"
      className="h-64 w-full select-none"
      style={{
        cursor: addingMode ? 'crosshair' : draggingHandle ? 'grabbing' : 'default',
        touchAction: 'none',
      }}
      onPointerDown={handleSvgPointerDown}
      onPointerMove={handleSvgPointerMove}
      onPointerUp={handleSvgPointerUp}
      onPointerCancel={handleSvgPointerUp}
    >
      <g strokeLinejoin="round" strokeLinecap="round" fill="none">
        <polyline points={path(0, Infinity)} stroke="#27272a" strokeWidth={10} />
        <polyline points={path(0, Infinity)} stroke="#71717a" strokeWidth={1.5} />
        {!addDrag && end > start && (
          <polyline points={path(start, end)} stroke="#f59e0b" strokeWidth={5.5} />
        )}
        {previewStart !== null && previewEnd !== null && previewEnd > previewStart && (
          <polyline
            points={path(previewStart, previewEnd)}
            stroke="#38bdf8"
            strokeWidth={6}
            strokeOpacity={0.9}
          />
        )}
      </g>

      {track.splits.map((s, i) => {
        const p = position(s);
        return (
          <rect
            key={i}
            x={unit(p.x - x) - 3.5}
            y={unit(-p.y - y) - 3.5}
            width="7"
            height="7"
            fill="#7cb9ec"
            stroke="#020617"
          />
        );
      })}

      {/* Existing turn badges */}
      {track.turns.map((c, i) => {
        const p = position(c.apexS);
        const active = c.apexS >= start && c.apexS <= end && (!activeTurn || c.id === activeTurn.id);
        return (
          <g
            key={c.id}
            onClick={(e) => {
              if (addingMode) return;
              e.stopPropagation();
              select?.(i);
            }}
            className={select && !addingMode ? 'cursor-pointer' : ''}
            transform={'translate(' + unit(p.x - x) + ' ' + unit(-p.y - y) + ')'}
          >
            <title>{c.name}</title>
            <circle
              r={active ? 10 : 9}
              stroke={active ? '#f59e0b' : '#52525b'}
              fill={active ? '#f59e0b' : '#111114'}
              opacity={addingMode ? 0.55 : 1}
            />
            <text
              textAnchor="middle"
              y="3.5"
              fontSize="9.5"
              fontWeight="700"
              fill={active ? '#000000' : '#d4d4d8'}
            >
              {c.id}
            </text>
          </g>
        );
      })}

      {/* Draggable Entry / Apex / Exit handles for the currently selected turn */}
      {activeTurn && onDragHandle && !addingMode && (
        <>
          {(
            [
              { kind: 'entryS' as const, label: '入', color: '#34d399', s: activeTurn.entryS },
              { kind: 'apexS' as const, label: '心', color: '#f59e0b', s: activeTurn.apexS },
              { kind: 'exitS' as const, label: '出', color: '#38bdf8', s: activeTurn.exitS },
            ] as const
          ).map((hItem) => {
            const p = position(hItem.s);
            const isDragging = draggingHandle === hItem.kind;
            return (
              <g
                key={hItem.kind}
                transform={'translate(' + unit(p.x - x) + ' ' + unit(-p.y - y) + ')'}
                style={{ cursor: isDragging ? 'grabbing' : 'grab' }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  svgRef.current?.setPointerCapture(e.pointerId);
                  setDraggingHandle(hItem.kind);
                }}
              >
                <title>{`拖动调整${hItem.label === '入' ? '入口' : hItem.label === '心' ? '弯心' : '出口'}位置（${hItem.s.toFixed(1)} m）`}</title>
                <circle
                  r={isDragging ? 11.5 : 9.5}
                  fill={hItem.color}
                  stroke="#000000"
                  strokeWidth={2}
                />
                <text
                  textAnchor="middle"
                  y="3.3"
                  fontSize="8.5"
                  fontWeight="800"
                  fill="#000000"
                >
                  {hItem.label}
                </text>
              </g>
            );
          })}
        </>
      )}

      {/* Dragging new corner start/end markers */}
      {addDrag && (
        <>
          {[addDrag.startS, addDrag.endS].map((s, idx) => {
            const p = position(s);
            return (
              <circle
                key={idx}
                cx={unit(p.x - x)}
                cy={unit(-p.y - y)}
                r="6"
                fill="#38bdf8"
                stroke="#000000"
                strokeWidth="2"
              />
            );
          })}
        </>
      )}

      {/* Start/Finish flag */}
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
  const [addingMode, setAddingMode] = useState(false);
  const [message, setMessage] = useState('');
  const [deleting, setDeleting] = useState('');

  useEffect(() => {
    setDraft(track);
    setSplitText(track.splits.join(', '));
    setIndex(0);
    setAddingMode(false);
  }, [track]);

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

  // Bounds of the currently selected turn so dragging never overlaps adjacent turns
  const prevExitBound = index > 0 ? draft.turns[index - 1].exitS : 0;
  const nextEntryBound = index + 1 < draft.turns.length ? draft.turns[index + 1].entryS : length;

  const handleDragTurnMarker = (kind: HandleKind, rawS: number) => {
    if (!turn) return;
    const s = Math.round(rawS * 2) / 2;
    if (kind === 'entryS') {
      const entryS = Math.max(prevExitBound, Math.min(turn.exitS - 3, s));
      const apexS = Math.max(entryS + 0.5, Math.min(turn.exitS - 0.5, turn.apexS));
      update({ entryS, apexS });
    } else if (kind === 'exitS') {
      const exitS = Math.min(nextEntryBound, Math.max(turn.entryS + 3, s));
      const apexS = Math.max(turn.entryS + 0.5, Math.min(exitS - 0.5, turn.apexS));
      update({ exitS, apexS });
    } else {
      const apexS = Math.max(turn.entryS + 0.5, Math.min(turn.exitS - 0.5, s));
      update({ apexS });
    }
  };

  // One-click AI refinement on the currently selected turn (after rough manual dragging)
  const handleAiRefineCurrent = () => {
    if (!turn) return;
    const refined = aiRefineTurnOnCenterline(
      draft.centerline,
      turn.entryS,
      turn.exitS,
      prevExitBound,
      nextEntryBound,
    );
    const dirLabel =
      refined.direction === 'left' ? '左弯' : refined.direction === 'right' ? '右弯' : 'S弯';
    update({
      entryS: refined.entryS,
      apexS: refined.apexS,
      exitS: refined.exitS,
      direction: refined.direction,
    });
    setMessage(
      `AI 已辅助精修 ${turn.id}（${dirLabel} · 入口 ${refined.entryS.toFixed(1)}m / 弯心 ${refined.apexS.toFixed(1)}m / 出口 ${refined.exitS.toFixed(1)}m${refined.peakRadiusM < 200 ? ` · 最小半径 ${refined.peakRadiusM.toFixed(1)}m` : ''}）`,
    );
  };

  // Drag roughly on the track sketch -> AI identifies exact turn boundaries, apex & direction
  const handleAddByDrag = (startS: number, endS: number) => {
    const lo = Math.min(startS, endS);
    const hi = Math.max(startS, endS);
    const mid = (lo + hi) * 0.5;

    // Find the free non-overlapping corridor containing `mid` (or nearest free gap)
    const sorted = [...draft.turns].sort((a, b) => a.entryS - b.entryS);
    let insertIdx = sorted.findIndex((t) => t.entryS > mid);
    if (insertIdx === -1) insertIdx = sorted.length;

    // If the user clicked inside an existing turn, gently inform them instead of overlapping
    const containingIdx = sorted.findIndex((t) => mid >= t.entryS && mid <= t.exitS);
    if (containingIdx >= 0 && hi - lo < 4) {
      setIndex(containingIdx);
      setAddingMode(false);
      setMessage(
        `该位置已在 ${sorted[containingIdx].id} 范围内，已自动选中该弯——可直接拖动「入 / 心 / 出」圆点或点「AI 辅助识别本弯」。`,
      );
      return;
    }

    const minBound = insertIdx > 0 ? sorted[insertIdx - 1].exitS : 0;
    const maxBound = insertIdx < sorted.length ? sorted[insertIdx].entryS : length;
    if (maxBound - minBound < 3.5) {
      setMessage('该处与相邻弯道空隙不足 3.5 m，请先拖动缩小相邻弯的「入 / 出」圆点后再添加。');
      return;
    }

    const refined = aiRefineTurnOnCenterline(draft.centerline, lo, hi, minBound, maxBound);
    const dirLabel =
      refined.direction === 'left' ? '左弯' : refined.direction === 'right' ? '右弯' : 'S弯';
    const nextTurns = [...sorted];
    nextTurns.splice(insertIdx, 0, {
      id: '',
      name: '',
      entryS: refined.entryS,
      apexS: refined.apexS,
      exitS: refined.exitS,
      direction: refined.direction,
    });
    const renumbered = nextTurns.map((t, k) => rename(t, k));
    setDraft({ ...draft, turns: renumbered });
    setIndex(insertIdx);
    setAddingMode(false);
    setMessage(
      `AI 已根据你的拖选范围识别出 ${renumbered[insertIdx].id} ${dirLabel}（${refined.entryS.toFixed(1)}–${refined.exitS.toFixed(1)} m，弯心 ${refined.apexS.toFixed(1)} m），可继续拖动圆点微调后保存。`,
    );
  };

  const exportJson = (model: TrackModel) => {
    try {
      validateTrack(model);
      const offset = loadSatelliteOffset(model.originLat, model.originLon);
      const provider = loadSatelliteProvider(model.originLat, model.originLon);
      const text = serializeTrackBundle(model, { provider, offset });
      const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const safeName = model.name.replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40) || 'track';
      a.href = url;
      a.download = `ApexKart-${safeName}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      setMessage(
        `已导出「${model.name}」赛道 JSON（含起终点线、${model.turns.length} 个弯道与卫星底图偏移）。`,
      );
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '导出失败，请先检查当前弯道配置。');
    }
  };

  const importJsonFile = async (file: File) => {
    try {
      const text = await file.text();
      const { track: imported, satellite } = parseTrackBundle(text);
      upsertTrack(imported);
      if (satellite?.offset) {
        saveSatelliteOffset(imported.originLat, imported.originLon, satellite.offset);
      }
      if (satellite?.provider) {
        saveSatelliteProvider(imported.originLat, imported.originLon, satellite.provider);
      }
      setList(library());
      const sameVenue =
        Math.hypot(imported.originLat - track.originLat, imported.originLon - track.originLon) <
        0.02;
      if (sameVenue) {
        apply(imported);
        setMessage(
          `已导入并应用「${imported.name}」（起终点线、${imported.turns.length} 弯${satellite?.offset ? '与卫星偏移' : ''}已同步）。`,
        );
      } else {
        setMessage(
          `已导入「${imported.name}」到本机模板库（${imported.turns.length} 弯），上传该赛道 VBO 时将自动匹配起终点与弯道。`,
        );
      }
    } catch (e) {
      setMessage('导入失败：' + (e instanceof Error ? e.message : '无法解析赛道 JSON 文件。'));
    }
  };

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

  const remove = () => {
    const turns = draft.turns.filter((_, i) => i !== index).map((c, i) => rename(c, i));
    setDraft({ ...draft, turns });
    setIndex(Math.max(0, Math.min(index, turns.length - 1)));
  };

  return (
    <section className="race-panel">
      <div className="race-head">
        <h3>
          <MapPin size={16} />
          赛道模板 · 人机协同弯道标定
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={addingMode ? 'race-primary' : ''}
            aria-pressed={addingMode}
            onClick={() => {
              setAddingMode((v) => !v);
              setMessage(
                !addingMode
                  ? '请在左侧赛道图上按住鼠标大概拖过要新增的弯道（或直接点击弯心），松手后 AI 将自动识别弯型与起止点。'
                  : '',
              );
            }}
          >
            <Plus size={14} />
            {addingMode ? '取消拖选添加' : '拖选添加弯道 (AI辅助)'}
          </button>
          <button
            type="button"
            onClick={() => exportJson(next)}
            title="导出当前赛道起终点线、弯道分段与卫星偏移为 JSON，分享给同学或同步到其他设备"
          >
            <Download size={14} />
            导出 JSON
          </button>
          <label
            className="clip-import"
            style={{
              height: '32px',
              padding: '0 10px',
              background: '#16161a',
              border: '1px solid #2c2c34',
              borderRadius: '2px',
              fontSize: '12.5px',
              color: '#e4e4e7',
            }}
            title="导入他人分享的赛道 JSON 模板，自动同步起终点线、弯道与卫星偏移"
          >
            <Upload size={14} />
            导入 JSON
            <input
              type="file"
              accept=".json,application/json"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void importJsonFile(file);
              }}
            />
          </label>
          <button type="button" onClick={() => apply()}>
            恢复自动识别
          </button>
        </div>
      </div>

      <div className="race-grid mt-4">
        <div className="space-y-2">
          {addingMode ? (
            <div className="flex items-center gap-2 rounded border border-sky-500/40 bg-sky-950/30 px-2.5 py-1.5 text-xs text-sky-200">
              <MousePointerClick size={14} className="shrink-0 text-sky-400" />
              <span>按住鼠标在赛道图上从入弯大概拖到出弯（或单点弯心），松手后 AI 自动精修边界与弯型</span>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-neutral-400">
              <span>直接拖动赛道图上的圆点调整当前弯：</span>
              <span className="text-emerald-400">● 绿 = 入口</span>
              <span className="text-amber-400">● 橙 = 弯心</span>
              <span className="text-sky-400">● 蓝 = 出口</span>
            </div>
          )}

          <TrackSketch
            track={{ ...draft, splits: splits.filter(Number.isFinite) }}
            start={turn?.entryS ?? 0}
            end={turn?.exitS ?? 0}
            select={(i) => {
              setAddingMode(false);
              setIndex(i);
            }}
            activeTurn={turn}
            addingMode={addingMode}
            onDragHandle={handleDragTurnMarker}
            onAddDragFinish={handleAddByDrag}
          />
          <p className="text-xs text-neutral-500">
            白旗为起终点，蓝方块为分段线 · 全长 {length.toFixed(1)} m（取自 {track.lapCount} 圈中位线）。
          </p>
        </div>

        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <label className="flex-1">
              模板名
              <input
                maxLength={60}
                placeholder="例如 汉江湾 · 顺时针"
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
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={!addingMode && i === index}
                  onClick={() => {
                    setAddingMode(false);
                    setIndex(i);
                  }}
                >
                  {c.id}
                </button>
              ))}
            </div>
            {turn && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleAiRefineCurrent}
                  title="根据你当前大致拖好的范围，用 AI 曲率算法自动校准弯型、精确弯心与入出弯边界"
                >
                  <Sparkles size={13} className="text-amber-400" />
                  AI 辅助识别本弯
                </button>
                <button type="button" aria-label="删除当前弯道" onClick={remove}>
                  <Trash2 size={14} />
                </button>
              </div>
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
          <div className="race-head">
            <button type="button" onClick={() => submit(false)}>
              仅应用到本场
            </button>
            <button type="button" className="race-primary" onClick={() => submit(true)}>
              <Save size={14} />
              保存并应用
            </button>
          </div>
          {(message || error) && (
            <div role="status" className="text-xs text-amber-300">
              {message || error}
            </div>
          )}
        </div>
      </div>

      {list.length > 0 && (
        <div className="mt-4 border-t border-slate-800 pt-3">
          <h3>本机模板 · {list.length}</h3>
          {list.map((t) => (
            <div key={t.name} className="race-head mt-3">
              <span>
                {t.name} · {Math.round(t.centerline.at(-1)!.s)} m · {t.turns.length} 弯
              </span>
              <div className="flex gap-2">
                <button type="button" onClick={() => apply(t)}>
                  加载模板
                </button>
                <button type="button" onClick={() => exportJson(t)}>
                  导出 JSON
                </button>
                <button
                  type="button"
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
      )}
    </section>
  );
}
