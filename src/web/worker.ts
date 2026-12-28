import { loadPatterns, type PatternFile, type PatternSet } from '../core/banner.ts';
import { perform, plan, type Task } from '../core/pipeline.ts';
import { toSvg, type Picture } from '../core/simplify.ts';
import { targetPicture, type Source, type Swatch, type TargetOptions } from '../core/target.ts';

export type Job =
  | { kind: 'load'; file: PatternFile }
  | { kind: 'plan'; img: Picture; cols: number; rows: number; detail: number; opt: TargetOptions; dyes: Record<number, number> }
  | Task;
export interface Planned { svg: string; swatches: Swatch[]; source: Source; goal: ReturnType<typeof targetPicture> }

let set: PatternSet;
self.onmessage = ({ data: { id, job } }: MessageEvent<{ id: number; job: Job }>) => {
  try {
    let result: unknown = null;
    if (job.kind === 'load') set = loadPatterns(job.file);
    else if (job.kind === 'plan') {
      const p = plan(set, job.img, job.cols, job.rows, job.detail, job.opt, job.dyes);
      result = { svg: toSvg(p.vector), swatches: p.swatches, source: p.source, goal: targetPicture(p.wall) } satisfies Planned;
    } else result = perform(set, job, (progress) => self.postMessage({ id, progress }));
    self.postMessage({ id, result });
  } catch (e) {
    self.postMessage({ id, error: String(e) });
  }
};
