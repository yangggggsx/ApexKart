import React, { useEffect, useRef } from 'react';
import { AlignedPoint } from '../telemetry/types';

interface GGDiagramProps {
  alignedPoints: AlignedPoint[];
  activeS: number | null;
}

export const GGDiagram: React.FC<GGDiagramProps> = ({ alignedPoints, activeS }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || alignedPoints.length === 0) return;

    const dpr = window.devicePixelRatio || 1;
    const size = 210;
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    canvas.style.width = `${size}px`;
    canvas.style.height = `${size}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    const style = getComputedStyle(canvas);

    ctx.fillStyle = '#101419';
    ctx.fillRect(0, 0, size, size);

    const cx = size / 2;
    const cy = size / 2;
    const maxG = Math.max(
      1.6,
      ...alignedPoints.map((p) =>
        Math.max(Math.hypot(p.refLatG, p.refLongG), Math.hypot(p.targetLatG, p.targetLongG)),
      ),
    );
    const rMax = size * 0.42;
    const gToPx = (g: number) => (g / maxG) * rMax;

    // Concentric rings at 0.5g, 1.0g, 1.5g
    for (const gRing of [0.5, 1.0, 1.5]) {
      ctx.beginPath();
      ctx.arc(cx, cy, gToPx(gRing), 0, Math.PI * 2);
      ctx.strokeStyle = gRing === 1.0 ? 'rgba(148, 163, 184, 0.32)' : 'rgba(51, 65, 85, 0.5)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = '#64748b';
      ctx.font = '500 10px ' + (style.getPropertyValue('--data').trim() || style.fontFamily);
      ctx.fillText(`${gRing.toFixed(1)}g`, cx + 3, cy - gToPx(gRing) + 9);
    }

    // Axes
    ctx.strokeStyle = 'rgba(100, 116, 139, 0.35)';
    ctx.beginPath();
    ctx.moveTo(cx - rMax, cy);
    ctx.lineTo(cx + rMax, cy);
    ctx.moveTo(cx, cy - rMax);
    ctx.lineTo(cx, cy + rMax);
    ctx.stroke();

    // Reference lap points (cyan, subtle)
    ctx.fillStyle = 'rgba(124, 185, 236, 0.52)';
    for (let i = 0; i < alignedPoints.length; i += 2) {
      const p = alignedPoints[i];
      const px = cx + gToPx(p.refLatG);
      const py = cy - gToPx(p.refLongG);
      ctx.fillRect(px - 1, py - 1, 2, 2);
    }

    // Target lap points
    ctx.fillStyle = 'rgba(239, 177, 100, 0.68)';
    for (let i = 0; i < alignedPoints.length; i += 2) {
      const p = alignedPoints[i];
      const px = cx + gToPx(p.targetLatG);
      const py = cy - gToPx(p.targetLongG);
      ctx.fillRect(px - 1.2, py - 1.2, 2.4, 2.4);
    }

    // Active cursor dot
    if (activeS !== null) {
      const pt = alignedPoints.find((p) => p.s >= activeS);
      if (pt) {
        const px = cx + gToPx(pt.targetLatG);
        const py = cy - gToPx(pt.targetLongG);
        ctx.beginPath();
        ctx.arc(px, py, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.strokeStyle = '#efb164';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }

    ctx.fillStyle = '#94a3b8';
    ctx.font = '10.5px ' + style.fontFamily;
    ctx.textAlign = 'center';
    ctx.fillText('加速 +G', cx, 12);
    ctx.fillText('刹车 -G', cx, size - 5);
  }, [alignedPoints, activeS]);

  return (
    <div className="flex flex-col items-center">
      <canvas ref={canvasRef} className="rounded-lg border border-slate-800" />
    </div>
  );
};
