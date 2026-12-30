#!/usr/bin/env node
/**
 * Parse plain-text project entries into assets/projectData.json format.
 *
 * Expected entry shape:
 *
 *   Project Title
 *   subtitle / tag line
 *
 *   First description paragraph.
 *
 *   Second description paragraph.
 *
 *   https://vimeo.com/123456
 *
 * Entries are separated by the next title/subtitle heading. URLs anywhere in
 * an entry (standalone, after "Excerpt:", or on their own line) are pulled out
 * as the project's video field. A title-only heading (no subtitle) is also
 * recognized when followed by a long description paragraph.
 *
 * Usage:
 *   node scripts/parse-projects.js projects.txt
 *   node scripts/parse-projects.js projects.txt -o assets/projectData.json
 *   node scripts/parse-projects.js projects.txt --merge assets/projectData.json
 *
 * --merge preserves main-image, more-images, catagory, and existing subtitles
 * from an existing projectData.json for entries with matching names. When no
 * -o/--output is given, --merge updates that file in place.
 *
 * --thumbnails fetches a primary image for entries with no main-image from
 * their Vimeo (oEmbed) or YouTube video link, saving it beside the output
 * JSON (e.g. assets/<slug>.jpg).
 */

const fs = require('fs');
const path = require('path');

const USAGE = `Usage:
  node scripts/parse-projects.js <input.txt> [-o output.json] [--merge existing.json] [--thumbnails]

Options:
  -o, --output <file>   Write JSON to a file instead of stdout
  --merge <file>        Preserve image fields/category from an existing JSON
                        (writes back to that file when -o is not given)
  --thumbnails          Fetch primary images from Vimeo/YouTube when main-image is empty
  -h, --help            Show this help
`;

function parseArgs(argv) {
  const args = { input: null, output: null, merge: null, thumbnails: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      console.log(USAGE);
      process.exit(0);
    } else if (arg === '-o' || arg === '--output') {
      args.output = argv[++i];
      if (!args.output) throw new Error(`${arg} requires a file path`);
    } else if (arg === '--merge') {
      args.merge = argv[++i];
      if (!args.merge) throw new Error('--merge requires a file path');
    } else if (arg === '--thumbnails') {
      args.thumbnails = true;
    } else if (!args.input) {
      args.input = arg;
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }
  if (!args.input) throw new Error('Missing input text file');
  // A common expectation is that --merge updates the given file directly.
  if (args.merge && !args.output) args.output = args.merge;
  return args;
}

function isUrlLine(line) {
  return /^https?:\/\/\S+$/i.test(line.trim());
}

function isSeparator(line) {
  return /^(-{3,}|\*{3,}|_{3,})$/.test(line.trim());
}

function likeTitle(line) {
  const s = line.trim();
  if (!s || s.length > 100) return false;
  if (/https?:\/\//i.test(s)) return false;
  if (/^</.test(s)) return false;
  if (/[.!?:;]$/.test(s)) return false;
  if (/^(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)\b/i.test(s)) return false;
  if (/\b(19|20)\d{2}\b/.test(s)) return false;
  return true;
}

// A tag/subtitle line is short, doesn't end like a sentence, and isn't a URL.
function likeSubtitle(line) {
  const s = line.trim();
  if (!s || s.length > 85) return false;
  if (/https?:\/\//i.test(s)) return false;
  if (/^</.test(s)) return false;
  if (/[.!?:;]$/.test(s)) return false;
  return true;
}

// Return heading info if this block looks like a title block:
//   [title, subtitle]  or  [title, subtitle, first description line]
// Title-only blocks are handled separately (they need lookahead).
function getTwoLineHeading(block) {
  if (block.length < 2 || block.length > 3) return null;
  const title = block[0].trim();
  const subtitle = block[1].trim();
  if (!likeTitle(title) || !likeSubtitle(subtitle)) return null;
  if (block.length === 3) {
    const third = block[2].trim();
    // A third line only belongs to the heading block if it reads like the start
    // of a description (e.g. "It's lit" has a one-line logline before the URL).
    if (third.length < 12 || !/[.!?]$/.test(third)) return null;
    return { title, subtitle, inlineDescription: third };
  }
  return { title, subtitle, inlineDescription: '' };
}

function getSingleLineHeading(block, blocks, index) {
  if (block.length !== 1) return null;
  const title = block[0].trim();
  if (!likeTitle(title)) return null;
  if (!/^[A-Z0-9]/.test(title)) return null;
  const next = blocks[index + 1];
  if (!next) return null;
  // If the next block is itself a two-line heading, this was probably a note
  // like "Include images of releases" rather than a project title.
  if (getTwoLineHeading(next)) return null;
  const nextText = next.join(' ').trim();
  if (nextText.length < 80) return null;
  if (isUrlLine(next[0])) return null;
  return { title, subtitle: '', inlineDescription: '' };
}

function toBlocks(text) {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let current = [];
  for (const line of lines) {
    if (line.trim() === '') {
      if (current.length) {
        blocks.push(current);
        current = [];
      }
    } else {
      current.push(line.replace(/\s+$/, ''));
    }
  }
  if (current.length) blocks.push(current);
  return blocks;
}

function makeProject({ title, subtitle, descriptionBlocks, video }) {
  return {
    name: title,
    subtitle: subtitle || '',
    description: descriptionBlocks.join('\n\n'),
    'main-image': '',
    'more-images': [],
    video: video || null,
  };
}

function parseProjects(text) {
  const blocks = toBlocks(text);
  const projects = [];
  let current = null;

  function finishCurrent() {
    if (!current) return;
    if (current.title || current.descriptionBlocks.length) {
      projects.push(makeProject(current));
    }
    current = null;
  }

  function startEntry(heading) {
    current = {
      title: heading.title,
      subtitle: heading.subtitle,
      descriptionBlocks: heading.inlineDescription ? [heading.inlineDescription] : [],
      video: null,
    };
  }

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const trimmedLines = block.map((l) => l.trim());

    if (trimmedLines.length === 1 && isSeparator(trimmedLines[0])) {
      finishCurrent();
      continue;
    }

    const heading = getTwoLineHeading(block) || getSingleLineHeading(block, blocks, i);
    if (heading) {
      finishCurrent();
      startEntry(heading);
      continue;
    }

    if (!current) continue; // ignore document title / preamble blocks

    // Pull the first URL in the entry out into the video field. URL-only lines
    // are removed; lines with labels like "Excerpt: <url>" are cleaned up.
    const outLines = [];
    let removedUrl = false;
    for (const line of block) {
      if (!current.video) {
        // Find the first bare URL, skipping URLs inside inline markdown links
        // like [label](https://example.com).
        let match = null;
        for (const m of line.matchAll(/https?:\/\/\S+/gi)) {
          if (/\]\($/.test(line.slice(0, m.index))) continue;
          match = m;
          break;
        }
        if (match) {
          current.video = match[0];
          removedUrl = true;
          const before = line.slice(0, match.index).trim();
          const after = line.slice(match.index + match[0].length).trim();
          const rest = [before, after].filter(Boolean).join(' ').trim();
          // Drop labels like "Excerpt:" or "Include images of releases:" that
          // only existed to introduce the URL.
          if (rest && !/^[A-Za-z ]+:\s*$/.test(rest)) outLines.push(rest);
          continue;
        }
      }
      outLines.push(line);
    }
    // If a URL was on its own line right after a label ("Excerpt:"), drop the
    // now-dangling label.
    if (removedUrl && outLines.length && /^[A-Za-z ]+:\s*$/.test(outLines[outLines.length - 1].trim())) {
      outLines.pop();
    }
    if (outLines.length) current.descriptionBlocks.push(outLines.join('\n'));
  }

  finishCurrent();
  return projects;
}

function normalizeName(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function mergeImages(projects, existingPath) {
  const existing = JSON.parse(fs.readFileSync(existingPath, 'utf8'));
  const oldProjects = Array.isArray(existing) ? existing : Object.values(existing);
  const byName = new Map();
  for (const p of oldProjects) byName.set(normalizeName(p.name), p);

  for (const project of projects) {
    const key = normalizeName(project.name);
    let old = byName.get(key);
    if (!old) {
      // Fallback for title variations, e.g. "Unknown atmospheres" vs
      // "Unknown Atmospheres at Hopscotch".
      for (const [oldKey, candidate] of byName) {
        if (oldKey.length >= 6 && key.length >= 6 &&
            (oldKey.startsWith(key) || key.startsWith(oldKey))) {
          old = candidate;
          break;
        }
      }
    }
    if (!old) continue;
    if (old['main-image']) project['main-image'] = old['main-image'];
    if (Array.isArray(old['more-images'])) project['more-images'] = old['more-images'];
    if (!project.subtitle && old.subtitle) project.subtitle = old.subtitle;
    if (old.catagory) {
      // Preserve the legacy category field right after main-image.
      const ordered = {};
      for (const [k, value] of Object.entries(project)) {
        ordered[k] = value;
        if (k === 'main-image') ordered.catagory = old.catagory;
      }
      Object.keys(project).forEach((k) => delete project[k]);
      Object.assign(project, ordered);
    }
  }
  return projects;
}

function slugify(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'project';
}

async function getThumbnailUrl(videoUrl) {
  const vimeo = videoUrl.match(/vimeo\.com\/(?:manage\/videos\/)?(\d+)/i);
  if (vimeo) {
    const apiUrl = `https://vimeo.com/api/oembed.json?url=${encodeURIComponent('https://vimeo.com/' + vimeo[1])}`;
    const res = await fetch(apiUrl);
    if (!res.ok) throw new Error(`Vimeo oEmbed returned ${res.status}`);
    const data = await res.json();
    if (!data.thumbnail_url) throw new Error('Vimeo oEmbed had no thumbnail_url');
    // Request a larger version of the thumbnail when the CDN supports it.
    return data.thumbnail_url.replace(/-d_[^/?]+(\?|$)/, '-d_1280x720$1');
  }

  const youtube = videoUrl.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/)([\w-]{11})/i);
  if (youtube) {
    return `https://img.youtube.com/vi/${youtube[1]}/maxresdefault.jpg`;
  }

  return null;
}

async function fetchThumbnails(projects, dir) {
  fs.mkdirSync(dir, { recursive: true });
  for (const project of projects) {
    if (project['main-image']) continue;
    if (!project.video) {
      console.error(`No image or video link for "${project.name}" — skipping`);
      continue;
    }
    try {
      let url = await getThumbnailUrl(project.video);
      if (!url) {
        console.error(`Unsupported video link for "${project.name}" — skipping`);
        continue;
      }
      let res = await fetch(url);
      // YouTube doesn't always have maxresdefault; fall back to hqdefault.
      if (!res.ok && /img\.youtube\.com/.test(url) && /maxresdefault/.test(url)) {
        url = url.replace('maxresdefault.jpg', 'hqdefault.jpg');
        res = await fetch(url);
      }
      if (!res.ok) throw new Error(`image request returned ${res.status}`);
      const filename = `${slugify(project.name)}.jpg`;
      const dest = path.join(dir, filename);
      const bytes = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(dest, bytes);
      project['main-image'] = filename;
      console.error(`Fetched thumbnail for "${project.name}" -> ${dest}`);
    } catch (err) {
      console.error(`Could not fetch thumbnail for "${project.name}": ${err.message}`);
    }
  }
  return projects;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const text = fs.readFileSync(args.input, 'utf8');
  let projects = parseProjects(text);

  if (projects.length === 0) {
    throw new Error('No project entries found in input.');
  }

  if (args.merge) {
    projects = mergeImages(projects, args.merge);
  }

  if (args.thumbnails) {
    const assetsDir = args.output
      ? path.dirname(path.resolve(args.output))
      : path.resolve('assets');
    projects = await fetchThumbnails(projects, assetsDir);
  }

  const json = JSON.stringify(projects, null, 2) + '\n';
  if (args.output) {
    fs.mkdirSync(path.dirname(path.resolve(args.output)), { recursive: true });
    fs.writeFileSync(args.output, json, 'utf8');
    console.error(`Wrote ${projects.length} project(s) to ${args.output}`);
  } else {
    process.stdout.write(json);
  }
}

if (require.main === module) {
  Promise.resolve().then(main).catch((err) => {
    console.error(`Error: ${err.message}`);
    console.error(USAGE);
    process.exit(1);
  });
}

module.exports = { parseProjects };
