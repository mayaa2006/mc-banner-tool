// Inner loop of the long search in deep.ts, compiled to src/core/deep.wasm.ts by scripts/build-deep.sh.
#define W 20
#define H 40
#define PX 800
#define MAXL 32
#define MAXV 96
typedef float f32;
typedef unsigned u32;
typedef f32 v4 __attribute__((vector_size(16)));
typedef int i4 __attribute__((vector_size(16)));

// Channels are kept side by side (r, g, b, unused) so that a pixel is one vector.
static v4 base[16][PX], tint[64][16][PX], pics[2][MAXL + 1][PX];
static f32 alpha[64][PX];
static v4 goal[MAXV][PX], d[PX], tmp[PX];
static f32 weight[MAXV][PX], penalty[MAXV];
#define N 48
static v4 table[N * N * N];
static int slots[MAXL], trial[MAXL], bestSlots[MAXL + 2], allowed[64], dyes[16];

f32 *p_base(void) { return (f32 *)base; }
f32 *p_tint(void) { return (f32 *)tint; }
f32 *p_alpha(void) { return (f32 *)alpha; }
f32 *p_goal(void) { return (f32 *)goal; }
f32 *p_weight(void) { return (f32 *)weight; }
f32 *p_penalty(void) { return penalty; }
f32 *p_table(void) { return (f32 *)table; }
int *p_slots(void) { return bestSlots; }
int *p_allowed(void) { return allowed; }
int *p_dyes(void) { return dyes; }

static u32 seed;
static u32 next(void) { seed += 0x6d2b79f5; u32 t = (seed ^ (seed >> 15)) * (1 | seed); t = (t + (t ^ (t >> 7)) * (61 | t)) ^ t; return t ^ (t >> 14); }
static f32 uni(void) { return (next() >> 8) * (1.f / 16777216.f); }
static int pick(int n) { return (int)(((unsigned long long)next() * n) >> 32); }
/** Natural log, good to about 1%, for the acceptance test only. */
static f32 ln(f32 x) { union { f32 f; int i; } u = { x }; return (u.i - 1064866805) * 8.2629582881927490e-8f; }

static f32 sq(v4 a) { a *= a; return a[0] + a[1] + a[2]; }

static void smooth(void) {
  for (int y = 0; y < H; y++) {
    v4 *r = d + y * W, *o = tmp + y * W;
    o[0] = 0.75f * r[0] + 0.25f * r[1];
    for (int x = 1; x < W - 1; x++) o[x] = 0.5f * r[x] + 0.25f * (r[x - 1] + r[x + 1]);
    o[W - 1] = 0.75f * r[W - 1] + 0.25f * r[W - 2];
  }
  for (int i = 0; i < W; i++) d[i] = 0.75f * tmp[i] + 0.25f * tmp[i + W];
  for (int i = W; i < PX - W; i++) d[i] = 0.5f * tmp[i] + 0.25f * (tmp[i - W] + tmp[i + W]);
  for (int i = PX - W; i < PX; i++) d[i] = 0.75f * tmp[i] + 0.25f * tmp[i - W];
}

static f32 edges(const f32 *w, f32 tol) {
  f32 e = 0;
  for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) {
    int i = y * W + x;
    f32 q = 0;
    if (x < W - 1) q += sq(d[i] - d[i + 1]);
    if (y < H - 1) q += sq(d[i] - d[i + W]);
    e += w[i] * (q / (q + tol));
  }
  return e;
}

static f32 far(const f32 *w) { f32 s = 0; for (int i = 0; i < PX; i++) s += w[i] * sq(d[i]); return s; }

/** Lower is better. Past a point a wrong colour costs little more, so halfway colours are no compromise. */
static f32 loss(const v4 *rgb, int view, f32 lines, f32 limit) {
  const v4 *g = goal[view];
  const f32 *w = weight[view], p = penalty[view];
  f32 near = 0;
  for (int i = 0; i < PX; i++) {
    i4 k = __builtin_convertvector(rgb[i] * ((N - 1) / 255.f) + 0.5f, i4);
    d[i] = table[k[0] * N * N + k[1] * N + k[2]] - g[i];
    f32 e = sq(d[i]);
    near += w[i] * (e / (e + 0.03f));
  }
  if (near * p >= limit) return near * p;
  f32 line = 0.3f * edges(w, 0.04f), wide = 0;
  smooth(); wide += far(w); line += 0.35f * edges(w, 0.02f);
  if ((near + 2 * wide + lines * line) * p >= limit) return (near + 2 * wide + lines * line) * p;
  smooth(); wide += far(w); line += 0.35f * edges(w, 0.01f);
  return (near + 2 * wide + lines * line) * p;
}

static int L, B, V, side;
static f32 now, best, LINES;

static void copy(v4 *a, const v4 *b) { for (int i = 0; i < PX; i++) a[i] = b[i]; }
static const v4 *draw(int b, const int *s, int from) {
  v4 (*o)[PX] = pics[!side];
  const v4 *a = from ? pics[side][from] : base[b];
  if (!from) copy(o[0], a);
  for (int k = from; k < L; k++) {
    if (s[k] < 0) copy(o[k + 1], a);
    else {
      const v4 *t = tint[s[k] >> 4][s[k] & 15];
      const f32 *m = alpha[s[k] >> 4];
      for (int i = 0; i < PX; i++) o[k + 1][i] = a[i] + m[i] * (t[i] - a[i]);
    }
    a = o[k + 1];
  }
  return a;
}
static int attempt(int b, const int *s, int from, int v, f32 limit) {
  f32 e = loss(from < 0 ? pics[side][L] : draw(b, s, from), v, LINES, limit);
  if (!(e < limit)) return 0;
  now = e; B = b; V = v;
  if (from >= 0) { for (int k = from ? 1 : L + 1; k <= from; k++) copy(pics[!side][k], pics[side][k]); if (from) copy(pics[!side][0], pics[side][0]); side = !side; }
  for (int k = 0; k < L; k++) slots[k] = s[k];
  if (e < best) { best = e; for (int k = 0; k < L; k++) bestSlots[k + 2] = s[k]; bestSlots[0] = b; bestSlots[1] = v; }
  return 1;
}
static void shift(int *s, int from, int to) { // Move one layer to another place in the stack.
  int x = s[from];
  for (; from < to; from++) s[from] = s[from + 1];
  for (; from > to; from--) s[from] = s[from - 1];
  s[to] = x;
}
#define SET() for (int q = 0; q < L; q++) s[q] = slots[q]
#define MIN(a, b) ((a) < (b) ? (a) : (b))

/** Annealing from what p_slots holds when keep is set, else from random layers; then a full polish. Returns the loss. */
f32 run(int layers, int patterns, int colours, int views, f32 lines, int steps, int seed0, int keep, f32 hot, f32 cold) {
  int *s = trial;
  L = layers; LINES = lines; seed = seed0 * 7919 + 1; best = 1e9f; side = 0; V = 0; B = dyes[pick(colours)];
#define ANY() (allowed[pick(patterns)] * 16 + dyes[pick(colours)])
  for (int k = 0; k < L; k++) slots[k] = keep ? bestSlots[k + 2] : uni() < 0.5f ? ANY() : -1;
  if (keep) { B = bestSlots[0]; V = bestSlots[1]; }
  SET(); attempt(B, s, 0, V, 1e8f);
  f32 T = hot, cool = 1;
  { f32 r = ln(cold / hot) / (steps / 1000 + 1); cool = 1 + r + r * r / 2 + r * r * r / 6; }
  for (int n = 0; n < steps; n++) {
    if (n % 1000 == 999) T *= cool;
    f32 limit = now - T * ln(uni() + 1e-9f), m = uni();
    int k = pick(L), j = pick(L), from = k;
    SET();
    if (m < 0.01f) { attempt(B, s, -1, pick(views), limit); continue; }
    if (m < 0.02f) { attempt(dyes[pick(colours)], s, 0, V, limit); continue; }
    if (m < 0.2f) { if (s[k] < 0) continue; s[k] = (s[k] & ~15) | dyes[pick(colours)]; }
    else if (m < 0.35f) { if (s[k] < 0) continue; s[k] = allowed[pick(patterns)] * 16 + (s[k] & 15); }
    else if (m < 0.55f) s[k] = ANY();
    else if (m < 0.6f) s[k] = -1;
    else if (m < 0.75f) { shift(s, k, j); from = MIN(j, k); }
    else if (m < 0.92f) { // Squeeze a new layer in, giving up an empty slot if there is one.
      int hole = j;
      for (int q = 0; q < L; q++) if (s[q] < 0) { hole = q; break; }
      s[hole] = ANY(); shift(s, hole, k); from = MIN(hole, k);
    } else { int x = s[k]; s[k] = uni() < 0.5f ? ANY() : s[j]; s[j] = x; from = MIN(j, k); }
    int same = 1;
    for (int q = from; q < L; q++) if (s[q] != slots[q]) { from = q; same = 0; break; }
    if (!same) attempt(B, s, from, V, limit);
  }
  for (int k = 0; k < L; k++) s[k] = bestSlots[k + 2];
  attempt(bestSlots[0], s, 0, bestSlots[1], 1e8f);
  for (int better = 1; better;) {
    better = 0;
#define TRY(b, from, v) if (attempt(b, s, from, v, now - 1e-6f)) better = 1
    for (int v = 0; v < views; v++) { SET(); TRY(B, -1, v); }
    for (int b = 0; b < colours; b++) { SET(); TRY(dyes[b], 0, V); }
    for (int k = 0; k < L; k++) {
      for (int p = 0; p < patterns; p++) for (int c = 0; c < colours; c++) { SET(); s[k] = allowed[p] * 16 + dyes[c]; TRY(B, k, V); }
      SET(); s[k] = -1; TRY(B, k, V);
      for (int j = 0; j < L; j++) { SET(); shift(s, k, j); TRY(B, MIN(j, k), V); }
    }
  }
  // Leave out layers that make no visible difference.
  for (int k = L - 1; k >= 0; k--) {
    SET();
    if (s[k] < 0) continue;
    s[k] = -1;
    if (attempt(B, s, k, V, now * 1.0002f)) for (int q = 0; q < L; q++) bestSlots[q + 2] = slots[q];
  }
  bestSlots[0] = B; bestSlots[1] = V;
  return now;
}
