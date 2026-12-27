/**
 * Supprime les previews Vercel devenues inutiles (chantier 52.7) : celles d'une branche disparue, et
 * toutes sauf la dernière d'une branche vivante. Ne touche jamais à un déploiement de production.
 *
 * Lancé par .github/workflows/preview-cleanup.yml. `DRY_RUN=1` liste sans supprimer.
 */
const {
  VERCEL_TOKEN,
  VERCEL_PROJECT_ID,
  VERCEL_TEAM_ID,
  GITHUB_TOKEN,
  GITHUB_REPOSITORY,
  DRY_RUN,
} = process.env;

if (!VERCEL_TOKEN || !VERCEL_PROJECT_ID || !VERCEL_TEAM_ID) {
  console.log(
    "::warning::VERCEL_TOKEN, VERCEL_PROJECT_ID ou VERCEL_TEAM_ID manquant : rien n'est nettoyé.",
  );
  process.exit(0);
}

async function call(url, token, method = "GET") {
  const res = await fetch(url, {
    method,
    headers: { authorization: `Bearer ${token}` },
  });
  if (!res.ok)
    throw new Error(
      `${method} ${new URL(url).pathname} : ${res.status} ${await res.text()}`,
    );
  return res.json();
}

async function liveBranches() {
  const names = new Set();
  for (let page = 1; ; page++) {
    const batch = await call(
      `https://api.github.com/repos/${GITHUB_REPOSITORY}/branches?per_page=100&page=${page}`,
      GITHUB_TOKEN,
    );
    for (const { name } of batch) names.add(name);
    if (batch.length < 100) return names;
  }
}

async function deployments() {
  const all = [];
  let until;
  do {
    const query = new URLSearchParams({
      projectId: VERCEL_PROJECT_ID,
      teamId: VERCEL_TEAM_ID,
      limit: "100",
      ...(until ? { until: String(until) } : {}),
    });
    const page = await call(
      `https://api.vercel.com/v6/deployments?${query}`,
      VERCEL_TOKEN,
    );
    all.push(...page.deployments);
    until = page.pagination?.next;
  } while (until);
  return all;
}

const branches = await liveBranches();
// Un dépôt a toujours une branche : une liste vide est une erreur, et supprimerait tout.
if (branches.size === 0) throw new Error("Aucune branche reçue de GitHub");

const kept = new Set();
const obsolete = [];
for (const deployment of (await deployments()).sort(
  (a, b) => b.created - a.created,
)) {
  const branch = deployment.meta?.githubCommitRef;
  // `target` est nul sur une preview. Sans branche, elle vient d'un envoi à la main : on la laisse.
  if (deployment.target || !branch) continue;
  if (branches.has(branch) && !kept.has(branch)) kept.add(branch);
  else obsolete.push({ id: deployment.uid, branch });
}

console.log(
  `${kept.size} preview(s) gardée(s), ${obsolete.length} à supprimer`,
);
for (const { id, branch } of obsolete) {
  console.log(
    `${DRY_RUN === "1" ? "à supprimer" : "supprimée"} : ${id} (${branch})`,
  );
  if (DRY_RUN !== "1")
    await call(
      `https://api.vercel.com/v13/deployments/${id}?teamId=${VERCEL_TEAM_ID}`,
      VERCEL_TOKEN,
      "DELETE",
    );
}
