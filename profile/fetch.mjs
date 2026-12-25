#!/usr/bin/env node
/**
 * profile/fetch.mjs
 *
 * Reads public data from the GitHub GraphQL API and saves it to
 * profile/data/github.json, which render.mjs draws the cards from.
 * With no GITHUB_TOKEN it prints a message and exits without an error,
 * so render.mjs falls back to the labelled sample data.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(HERE, 'data');
const OUT_FILE = path.join(OUT_DIR, 'github.json');

const token = process.env.GITHUB_TOKEN;
const login = process.env.GITHUB_LOGIN || 'omar-tech1';

if (!token) {
  console.log('No GITHUB_TOKEN set, skipping fetch. The cards will use sample data.');
  process.exit(0);
}

const query = `query($login: String!) {
  user(login: $login) {
    login
    followers { totalCount }
    contributionsCollection {
      totalCommitContributions
      totalPullRequestContributions
      totalIssueContributions
      contributionCalendar {
        totalContributions
        weeks { contributionDays { date contributionCount } }
      }
    }
    pullRequests(first: 1) { totalCount }
    issues(first: 1) { totalCount }
    repositories(first: 100, privacy: PUBLIC, isFork: false, ownerAffiliations: OWNER, orderBy: { field: PUSHED_AT, direction: DESC }) {
      totalCount
      nodes {
        name
        stargazerCount
        languages(first: 20, orderBy: { field: SIZE, direction: DESC }) {
          edges { size node { name color } }
        }
      }
    }
  }
}`;

async function main() {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'profile-cards',
    },
    body: JSON.stringify({ query, variables: { login } }),
  });

  const body = await res.json();
  if (!res.ok || body.errors) {
    console.error('GitHub GraphQL error:', JSON.stringify(body.errors || body, null, 2));
    process.exit(1);
  }

  const user = body.data.user;
  if (!user) {
    console.error(`No user returned for ${login}`);
    process.exit(1);
  }

  const calendar = user.contributionsCollection.contributionCalendar.weeks
    .flatMap((w) => w.contributionDays)
    .map((d) => ({ date: d.date, count: d.contributionCount }));

  const stars = user.repositories.nodes.reduce((a, r) => a + r.stargazerCount, 0);

  const langTotals = new Map();
  for (const repo of user.repositories.nodes) {
    for (const edge of repo.languages.edges) {
      const key = edge.node.name;
      const cur = langTotals.get(key) || { name: key, color: edge.node.color || '#888888', size: 0 };
      cur.size += edge.size;
      langTotals.set(key, cur);
    }
  }
  const languages = [...langTotals.values()].sort((a, b) => b.size - a.size).slice(0, 6);

  const data = {
    fetchedAt: new Date().toISOString(),
    login: user.login,
    followers: user.followers.totalCount,
    repos: user.repositories.totalCount,
    stars,
    commits: user.contributionsCollection.totalCommitContributions,
    pullRequests: user.pullRequests.totalCount,
    issues: user.issues.totalCount,
    calendar,
    languages,
  };

  await fs.mkdir(OUT_DIR, { recursive: true });
  await fs.writeFile(OUT_FILE, JSON.stringify(data, null, 2) + '\n');
  console.log(`saved ${calendar.length} contribution days and ${languages.length} languages to profile/data/github.json`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
