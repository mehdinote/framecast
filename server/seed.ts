import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { transaction, type DB } from "./db";
import { removeFile } from "./media";

const demos = [
  {
    key: "product",
    title: "Welcome to Framecast — product walkthrough",
    description: "A quick tour of asynchronous video: record your screen, share a link, and collect feedback right on the timeline.",
    tags: ["Product", "Walkthrough"],
    privacy: "public",
    views: 128,
    chapters: ["The weekly overview", "From idea to shipped", "Keeping the team in sync"],
    comments: [
      [2.4, "Maya Chen", "This overview makes the weekly review so much easier to follow."],
      [8.1, "Omar Haddad", "Love how the next steps are all in one place."],
      [14.2, "Lina Martin", "Let's use this format for our Monday updates."],
    ],
  },
  {
    key: "design",
    title: "Onboarding redesign — design review",
    description: "Walking through the three screens of the new onboarding flow and the decisions behind each layout.",
    tags: ["Design", "Walkthrough"],
    privacy: "unlisted",
    views: 64,
    chapters: ["Welcome screen", "Inviting your team", "Creating a first project"],
    comments: [
      [3.2, "Lina Martin", "The warmer palette feels much more approachable."],
      [9.5, "Maya Chen", "Could we add a skip option to the invitation step?"],
    ],
  },
  {
    key: "engineering",
    title: "Release 2.4 — engineering update",
    description: "Deployment status, latency improvements, and the remaining work before the 2.4 release.",
    tags: ["Engineering"],
    privacy: "public",
    views: 91,
    chapters: ["Release overview", "Deployment health", "Next milestones"],
    comments: [
      [4.0, "Omar Haddad", "Latency looks great after the caching change."],
      [11.8, "Sam Rivera", "I'll check the staging deployment this afternoon."],
    ],
  },
] as const;

export function seedDemo(db: DB, mediaDir: string, assetsDir: string) {
  if (db.prepare("SELECT value FROM settings WHERE key = 'seeded'").get()) return;
  const count = (db.prepare("SELECT COUNT(*) AS n FROM videos").get() as { n: number }).n;
  if (count > 0) {
    db.prepare("INSERT OR REPLACE INTO settings(key, value) VALUES ('seeded', '1')").run();
    return;
  }
  const copied: string[] = [];
  try {
    transaction(db, () => {
      demos.forEach((demo, i) => {
        const id = randomUUID();
        const file = `${id}.webm`;
        const thumbnail = `${id}.jpg`;
        for (const [source, dest] of [
          [`demo-${demo.key}.webm`, file],
          [`demo-${demo.key}.jpg`, thumbnail],
        ]) {
          const target = path.join(mediaDir, dest);
          copied.push(target);
          fs.copyFileSync(path.join(assetsDir, source), target);
        }
        const created = new Date(Date.now() - (i * 19 + 1) * 3600 * 1000).toISOString();
        const size = fs.statSync(path.join(mediaDir, file)).size;
        db.prepare(`INSERT INTO videos
          (id,title,description,tags,privacy,mime,original_file,file,duration,original_duration,size,views,trim_start,trim_end,chapters,thumbnail,created_at,updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .run(id, demo.title, demo.description, JSON.stringify(demo.tags), demo.privacy, "video/webm",
            file, file, 18, 18, size, demo.views, 0, 18,
            JSON.stringify(demo.chapters.map((title, j) => ({ time: j * 6, title }))),
            thumbnail, created, created);
        for (const [time, author, body] of demo.comments) {
          db.prepare("INSERT INTO comments(id,video_id,author,body,time,created_at) VALUES (?,?,?,?,?,?)")
            .run(randomUUID(), id, author, body, time, created);
        }
        const emojis = ["🔥", "👏", "🔥", "💡", "❤️", "👀", "👏"];
        emojis.forEach((emoji, j) => {
          db.prepare("INSERT INTO reactions(id,video_id,emoji,time,created_at) VALUES (?,?,?,?,?)")
            .run(randomUUID(), id, emoji, 1.5 + j * 2.2, created);
        });
      });
      db.prepare("INSERT INTO settings(key,value) VALUES ('seeded','1')").run();
    });
  } catch (error) {
    copied.forEach(removeFile);
    throw error;
  }
}
