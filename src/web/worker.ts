import { loadPatterns, type PatternFile, type PatternSet } from '../core/banner.ts';
import { fitBanner, type FitOptions, type Fitted } from '../core/fit.ts';
import { plan } from '../core/pipeline.ts';
import { toSvg, type Picture } from '../core/simplify.ts';
import { targetPicture, type Swatch, type Target, type TargetOptions } from '../core/target.ts';

export type Job =
  | { kind: 'load'; file: PatternFile }
  | { kind: 'plan'; img: Picture; cols: number; rows: number; detail: number; opt: TargetOptions; dyes: Record<number, number> }
  | { kind: 'fit'; target: Target; options: FitOptions };
export interface Planned { svg: string; swatches: Swatch[]; targets: Target[]; goal: ReturnType<typeof targetPicture> }

let set: PatternSet;
self.onmessage = ({ data: { id, job } }: MessageEvent<{ id: number; job: Job }>) => {
  try {
    let result: Planned | Fitted[] | null = null;
    if (job.kind === 'load') set = loadPatterns(job.file);
    else if (job.kind === 'plan') {
      const p = plan(set, job.img, job.cols, job.rows, job.detail, job.opt, job.dyes);
      result = { svg: toSvg(p.vector), swatches: p.swatches, targets: p.targets, goal: targetPicture(p.wall) };
    } else result = fitBanner(set, job.target, job.options, (progress) => self.postMessage({ id, progress }));
    self.postMessage({ id, result });
  } catch (e) {
    self.postMessage({ id, error: String(e) });
  }
};
