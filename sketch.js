// ── Firefox 160 Linux/AMD channel-swap workaround ─────────────
// Firefox 160 with GPU-accelerated 2D canvases uploads 2D-canvas pixels to
// WebGL textures with red and blue swapped (Mozilla bug 2092687 / 2089043,
// fixed in Firefox 160.0.1). p5 uploads its 2D graphics buffers (popup
// overlays) and loaded-image canvases via texImage2D, so the entire scene's
// colors swapped — teal backdrop became yellow-green, gold became blue, and
// warm project thumbnails looked teal. This happened only once a canvas was
// large enough to be accelerated, which is why only certain viewport sizes
// were affected. Requesting `willReadFrequently` keeps p5's 2D canvases on
// the CPU backing path, bypassing the broken accelerated upload path.
(function patchFirefox160CanvasSwap() {
  const match = navigator.userAgent.match(/Firefox\/(\d+)/);
  if (!match || Number(match[1]) > 160) return;
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, attrs) {
    if (type === '2d') {
      const base = attrs && typeof attrs === 'object' ? attrs : {};
      attrs = Object.assign({}, base, { willReadFrequently: true });
    }
    return origGetContext.call(this, type, attrs);
  };
})();

let bioBlurb = "Jesse Mejía is an artist, programmer, and educator."
let projects = []; // populated in preload from projectData.json
let projectData;
let projectImages = [];
let projectMoreImages = [];
let particles = []; //for now seperating movement logic from project data
let turquoise;
let tTurquoise;
let magenta;
let gold;

let vimeoIframe;
let cnv;

let contentG;
let cubeSize;

let wHovered = false;
let bioData;                        // loaded from assets/bio.json
let bioImage;                       // loaded from bioData.image path
let bioMode = false;                // true when the bio overlay is open
let bioScrollY = 0;
let bioOverlay;

let biohovered = false;

let linksMode = false;             // true when the links overlay is open
let linkshovered = false;
let linksPanel;                    // full-screen DOM overlay for the links list
let linksBox;                      // centered box inside linksPanel
let linksTitle;                    // "Links" heading div inside linksBox
let linkEls = [];                  // DOM anchors for the links (for responsive sizing)
let linksVisible = false;          // whether linksPanel is currently shown

let contactMode = false;             // true when the contact overlay is open
let contactForm;
let contacthovered = false;
let contactSubmitted = false;       // true after successful form submission

let shaderHovered = false;          // true when the mouse is over the bottom-center FX box
let galleryMode = false;
let exitHovered = false;
let historyPushed = false;          // true while the current non-default state is recorded in history
let hoveredProjectId = -1; // project index of the currently hovered cube
let projectMode = false;
let selectedProjectId = -1;
let projectScrollY = 0;
let projectScrollMax = 0;       // max scroll for the open project description
let projectScrollPage = 300;    // amount scrolled per indicator click
let projectOverlay;
let descFont;

let videoMode = false;          // true when a full-screen Vimeo is playing
let videoLoaded = false;        // true once the Vimeo video has started playing
let imageBounds = [];           // populated during project box render for click detection
let projectBackBtn = null;      // {x,y,w,h} of the gold "back" button in the project box
let projectBox = null;          // {x,y,w,h} of the project box (kept in sync for outside-click close)
let bioBackBtn = null;          // {x,y,w,h} of the gold "back" button in the bio box
let bioScrollBounds = [];       // clickable scroll-arrow bounds for the bio box
let bioScrollMax = 0;
let bioScrollPage = 300;
let mainBox = { w: 0, h: 0 };   // main bio-blurb box dims, recomputed each frame in draw()
let projectLinkLayer;           // DOM container for inline description link anchors
let projectTextLayer;           // DOM overlay for selectable/copyable project description text
let projectTextBox;             // scrollable/selectable text box positioned over the description area
let projectTextHTML = '';       // last-rendered HTML for the text layer (avoid redundant DOM updates)
let mouseHitbox = {             // virtual stationary particle for the cursor hitbox
  position: null,
  velocity: null,
  size: 0,
  birthTime: 0,
};
let projectLinkEls = [];        // pooled <a> elements (one per link, recreated each frame)
let projectLinkRects = [];      // screen rects of visible inline links (this frame)

// ── Shader system ─────────────────────────────────────────────
// Each entry's source lives as plain JS strings, so shaders are inspectable
// (shown in the panel) and editable (recompiled from the panel textareas).
const SHADERS = [
  {
    id: 'crt',
    name: 'CRT',
    description: 'CRT emulation filter (scanlines, grille, curvature, flicker)',
    // p5 1.x filter vertex shader: maps the filter quad into clip space and
    // forwards UVs to the fragment shader. Must match p5 1.10.0's filter() contract.
    vert: `
attribute vec3 aPosition;
attribute vec2 aTexCoord;

varying vec2 vTexCoord;

void main() {
  vTexCoord = aTexCoord;
  vec4 positionVec4 = vec4(aPosition, 1.0);
  // Map 0..1 quad to clip space (-1..1) for the full-screen filter pass
  positionVec4.xy = positionVec4.xy * 2.0 - 1.0;
  gl_Position = positionVec4;
}
`,
    frag: `
precision highp float;

varying vec2 vTexCoord;

uniform sampler2D tex0;      // the canvas, as a texture (set by filter(SHADER))
uniform vec2 texelSize;      // size of one texel
uniform vec2 canvasSize;     // pixel dimensions of the canvas
uniform float filterParameter;
uniform float uTime;         // seconds since load (animated flicker / roll)

// subtle barrel curvature so the screen bulges like a real CRT tube
vec2 barrel(vec2 uv) {
  vec2 c = uv - 0.5;
  float r2 = dot(c, c);
  return uv + c * (0.14 * r2);
}

void main() {
  vec2 uv = barrel(vTexCoord);

  // clamp-curled UVs: areas outside the tube render black (the mask edge)
  vec4 base = texture2D(tex0, uv);

  // chromatic aberration: sample R/G/B with tiny offsets from the center,
  // stronger toward the edges (typical of CRT optics)
  float dist = length(uv - 0.5) * 2.0;
  float ca = 0.0012 + 0.0016 * dist * dist;
  float r = texture2D(tex0, uv + vec2(ca, 0.0)).r;
  float g = texture2D(tex0, uv).g;
  float b = texture2D(tex0, uv - vec2(ca, 0.0)).b;

  // scanlines: alternating brightness per row (1px dark line every other row)
  float scanline = sin(uv.y * canvasSize.y * 3.14159);
  float scan = 0.82 + 0.18 * scanline;

  // aperture grille: vertical RGB phosphor stripes
  float grilleX = sin(uv.x * canvasSize.x * 3.14159 * 0.5);
  float grille = 0.88 + 0.12 * grilleX;

  // phosphor glow: lift overall brightness a touch
  float glow = 1.04;

  // vignette: darken the corners of the tube
  float vig = 1.0 - 0.32 * pow(length(uv - 0.5) * 2.0, 2.5);

  // slow roll / flicker so the image feels alive
  float flicker = 0.985 + 0.015 * sin(uTime * 12.0) * sin(uTime * 37.0 + uv.y * 40.0);

  vec3 color = vec3(r, g, b) * scan * grille * glow * vig * flicker;

  // outside the curved mask: pure black
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    color = vec3(0.0);
  }

  gl_FragColor = vec4(color, base.a);
}
`,
  },
];
let shaderCache = {};         // id -> compiled p5.Shader (or null if unloaded)
let activeShaderId = null;    // id of the currently applied filter, null = none
let shaderMode = false;       // true when the shader panel is open
let selectedShaderId = null;  // shader currently shown in the panel editor
let shaderPanel;              // DOM container for the shader list/editor
let shaderListBox;            // the <ul>-ish list of shaders inside the panel
let shaderVertBox;            // editable vertex-source <textarea>
let shaderFragBox;            // editable fragment-source <textarea>
let shaderStatusLine;         // compile status / error output line

// description typography — change these ratios to resize the project body text
const DESC_TEXT_RATIO = 0.014;   // text size as fraction of screen width
const DESC_LINE_RATIO = 0.020;   // line height as fraction of screen width (larger than text size for readability)

// wind params
const WIND_SCALE = 0.002;
const WIND_STRENGTH = 0.08;
const WIND_TIME_SCALE = 0.0002;

// mouse hitbox bounce: how much faster cubes leave the cursor than they hit it
// (>1 = super-elastic whack; 1 = perfect bounce; <1 = damped)
const MOUSE_BOUNCE = 1.8;

// ── Contact form ─────────────────────────────────────────────
const FORMSPREE_ID = 'YOUR_FORM_ID'; // replace with your Formspree form ID
const FORMSPREE_URL = `https://formspree.io/f/${FORMSPREE_ID}`;

// ── Links overlay ────────────────────────────────────────────
const LINKS = [
  { label: 'Parallel Studio', url: 'https://parallel.studio' },
  { label: 'Instagram',       url: 'https://instagram.com/bananeurysm' },
  { label: 'GitHub',          url: 'https://github.com/jmej' },
  { label: 'Soundcloud',      url: 'https://soundcloud.com/losdatos' },
];

//cube rotation
let currentRot = { x: 0, y: 0 };
let targetRot = { x: 0, y: 0 };
let lastSwitch = 0;
const SWITCH_INTERVAL = 5000; // ms between rotation target changes

function preload() {
  console.log("preloading assets...");
  header = loadFont('assets/Team-Athletics-Freeware.ttf');
  descFont = loadFont('assets/SpaceGrotesk-VariableFont_wght.ttf');
  //needed a callback to make the map work since loadJSON is async
  // cache-buster: projectData.json is frequently edited, and unlike sketch.js
  // it has no ?v= query on the script tag — this keeps the browser from
  // serving a stale copy that predates the most recent JSON changes
  loadJSON('assets/projectData.json?v=24', data => {
    projects = Object.values(data).map(Project.fromJSON);
    console.log(data);
    for (let i = 0; i < projects.length; i++) {
      if(projects[i].mainImage){
        projectImages[i] = loadImage("assets/" + encodeURIComponent(projects[i].mainImage))
        console.log("loading an image for project " + projects[i].name);
      }
      projectMoreImages[i] = [];
      for (let imgPath of projects[i].moreImages) {
        projectMoreImages[i].push(loadImage("assets/" + encodeURIComponent(imgPath)));
      }
    }
  });
  // load bio data and image
  loadJSON('assets/bio.json?v=18', data => { bioData = data; });
  bioImage = loadImage('assets/' + encodeURIComponent('P1140049.jpg'));
}

function setup() {
  cnv = createCanvas(windowWidth, windowHeight, WEBGL);
  cnv.style('position', 'relative');
  cnv.style('z-index', '1'); // canvas above the video
  turquoise = color(64, 224, 208);
  tTurquoise = color(64, 224, 208, 230); //same turquoise with some transparency
  magenta   = color(255, 0, 255);
  gold = color(255,200,87);
  for (let i = 0; i < projects.length; i++){ //create a particle for each project
    particles.push(new Particle(i)); //pass i for project id
  }
  textFont(header);
  projectOverlay = createGraphics(width, height); // 2D overlay for project box
  projectOverlay.textFont(header);
  bioOverlay = createGraphics(width, height); // 2D overlay for bio box
  bioOverlay.textFont(header);
  createContactForm(); // p5.js DOM overlay for the contact form
  createLinks();       // p5.js DOM overlay for the links list
  createVimeoIframe(); // create iframe (hidden by default)
  // createShadersPanel(); // FX feature (disabled for now)

  // DOM layer that holds the clickable <a> anchors for inline description
  // links. It sits above the canvas (so anchors receive clicks) but below the
  // full-screen overlays. pointer-events:none lets clicks pass through except
  // exactly on the anchors.
  // NOTE: this must live in <body>, NOT inside the canvas element — DOM
  // children of a <canvas> are fallback content and never render, which would
  // make the anchors invisible and unclickable. The canvas fills the viewport
  // at (0,0), so fixed positioning aligns 1:1 with the overlay buffer.
  projectLinkLayer = createDiv('');
  projectLinkLayer.style('position', 'fixed');
  projectLinkLayer.style('left', '0');
  projectLinkLayer.style('top', '0');
  projectLinkLayer.style('width', '100vw');
  projectLinkLayer.style('height', '100vh');
  projectLinkLayer.style('pointer-events', 'none');
  projectLinkLayer.style('z-index', '5');

  // DOM layer for selectable/copyable project description text. Text is drawn
  // visibly on the canvas, so this layer renders transparent text positioned
  // over it to enable selection and copy/paste without changing the look.
  projectTextLayer = createDiv('');
  projectTextLayer.style('position', 'fixed');
  projectTextLayer.style('left', '0');
  projectTextLayer.style('top', '0');
  projectTextLayer.style('width', '100vw');
  projectTextLayer.style('height', '100vh');
  projectTextLayer.style('pointer-events', 'none');
  projectTextLayer.style('z-index', '6');

  projectTextBox = createDiv('');
  projectTextBox.parent(projectTextLayer);
  projectTextBox.addClass('project-text-box');
  projectTextBox.style('position', 'absolute');
  projectTextBox.style('overflow-y', 'auto');
  projectTextBox.style('overflow-x', 'hidden');
  projectTextBox.style('pointer-events', 'none');
  projectTextBox.style('user-select', 'text');
  projectTextBox.style('-webkit-user-select', 'text');
  projectTextBox.style('color', 'rgba(0,0,0,0)');
  projectTextBox.style('z-index', '6');
  projectTextBox.style('display', 'none');
  // Hide scrollbar but keep scrollability
  projectTextBox.style('scrollbar-width', 'none'); // Firefox
  projectTextBox.elt.style.msOverflowStyle = 'none'; // old Edge/IE
  // Keep projectScrollY in sync with native scrolling
  projectTextBox.elt.addEventListener('scroll', () => {
    if (!projectMode) return;
    projectScrollY = projectTextBox.elt.scrollTop;
  });
  // Prevent clicks on the text box from bubbling in a way that confuses things,
  // but allow plain clicks (no selection) to trigger image/back/close logic.
  projectTextBox.elt.addEventListener('click', (e) => {
    if (!projectMode) return;
    if (e.target && e.target.closest && e.target.closest('a')) return; // link click
    // Scroll arrow clicks should work even if text is currently selected.
    const proj = projects[selectedProjectId];
    for (let b of imageBounds) {
      if ((b.type === 'scroll-up' || b.type === 'scroll-down') &&
          e.clientX >= b.x && e.clientX <= b.x + b.w &&
          e.clientY >= b.y && e.clientY <= b.y + b.h) {
        handleProjectHitBound(b, proj);
        e.preventDefault();
        return;
      }
    }
    const sel = window.getSelection();
    if (sel && sel.toString().length > 0) return; // user selected text
    handleProjectOverlayClick(e.clientX, e.clientY);
  });

  // Listen for Vimeo's postMessage "play" event to dismiss the loading text.
  window.addEventListener('message', function (e) {
    try {
      const d = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
      if (d && typeof d.event === 'string' && d.event === 'play') {
        videoLoaded = true;
        showVimeoBackground();
      }
    } catch (_) { /* ignore */ }
  });

  // Browser back button: reset to the default state when the app is showing
  // a gallery/project/overlay (we pushed an entry when it opened). If the app
  // is already in the default state, do nothing so the browser truly goes
  // back to the previous page.
  window.addEventListener('popstate', function () {
    if (!isDefaultState()) {
      resetToDefaultState();
      historyPushed = false;
    }
  });
}

// ── Contact form (p5.js DOM overlay, no separate CSS) ────────
function createContactForm() {
  // Full-screen backdrop
  contactForm = createDiv('');
  contactForm.style('position', 'fixed');
  contactForm.style('left', '0');
  contactForm.style('top', '0');
  contactForm.style('width', '100vw');
  contactForm.style('height', '100vh');
  contactForm.style('background', 'rgba(64,224,208,0.88)'); // tTurquoise
  contactForm.style('display', 'flex');
  contactForm.style('align-items', 'center');
  contactForm.style('justify-content', 'center');
  contactForm.style('z-index', '10000');
  contactForm.style('pointer-events', 'auto');

  // Centered box (80 % × 62 %) with magenta border and turquoise fill,
  // matching the project/bio/links boxes
  const box = createDiv('');
  box.parent(contactForm);
  box.style('width', '80vw');
  box.style('height', '62vh');
  box.style('border', '4px solid rgb(255,0,255)');         // magenta
  box.style('box-sizing', 'border-box');
  box.style('background', 'rgb(64,224,208)');               // turquoise
  box.style('display', 'flex');
  box.style('flex-direction', 'column');
  box.style('padding', '2vw');
  box.style('position', 'relative');
  box.style('overflow', 'auto');
  box.style('font-family', '"Space Grotesk", sans-serif');

  // Viewport-aware type scale (same as the project/bio boxes): below 1000px
  // wide the font holds its size instead of shrinking with the window.
  const typeScale = Math.max(window.innerWidth, 1000) / window.innerWidth;
  const vw = (base) => (base * typeScale) + 'vw';

  // "CONTACT" title (Team Athletics font) — bigger, like the project titles
  const title = createDiv('CONTACT');
  title.parent(box);
  title.style('color', 'rgb(255,200,87)');                  // gold
  title.style('font-family', '"Team Athletics Freeware", sans-serif');
  title.style('font-size', vw(4));
  title.style('line-height', vw(4));
  title.style('margin-bottom', '1.5vh');
  title.style('flex-shrink', '0');

  // Close "X" button (top-right corner of the box)
  const closeBtn = createDiv('✕');
  closeBtn.parent(box);
  closeBtn.style('position', 'absolute');
  closeBtn.style('top', '1vw');
  closeBtn.style('right', '1.5vw');
  closeBtn.style('font-size', vw(2.6));
  closeBtn.style('line-height', '1');
  closeBtn.style('cursor', 'pointer');
  closeBtn.style('color', '#000');
  closeBtn.style('font-family', 'sans-serif');
  closeBtn.style('user-select', 'none');
  closeBtn.mouseClicked(() => { contactMode = false; contactForm.hide(); });

  // Shared field styles: bold Team Athletics labels + big Space Grotesk inputs
  // with chunky borders, matching the rest of the site's aesthetic
  const fieldStyles = {
    'width': '100%',
    'box-sizing': 'border-box',
    'padding': '0.8vh 1vw',
    'margin-bottom': '1.5vh',
    'border': '3px solid rgba(0,0,0,0.55)',
    'border-radius': '0',
    'background': '#fff',
    'font-size': vw(1.8),
    'font-family': '"Space Grotesk", sans-serif',
  };

  function makeLabel(text) {
    const s = createSpan(text).parent(box);
    s.style('color', '#000');
    s.style('font-family', '"Team Athletics Freeware", sans-serif');
    s.style('font-size', vw(2.2));
    s.style('line-height', vw(2.2));
    s.style('margin-bottom', '0.3vh');
    s.style('flex-shrink', '0');
    return s;
  }

  // Name field
  makeLabel('Name');
  const nameInp = createInput('');
  nameInp.parent(box);
  nameInp.attribute('type', 'text');
  nameInp.attribute('name', 'name');
  nameInp.attribute('required', '');
  for (const [k, v] of Object.entries(fieldStyles)) nameInp.style(k, v);

  // Email field
  makeLabel('Email');
  const emailInp = createInput('');
  emailInp.parent(box);
  emailInp.attribute('type', 'email');
  emailInp.attribute('name', '_replyto');
  emailInp.attribute('required', '');
  for (const [k, v] of Object.entries(fieldStyles)) emailInp.style(k, v);

  // Message field
  makeLabel('Message');
  const msgInp = createElement('textarea');
  msgInp.parent(box);
  msgInp.attribute('name', 'message');
  msgInp.attribute('required', '');
  for (const [k, v] of Object.entries(fieldStyles)) msgInp.style(k, v);
  msgInp.style('min-height', '16vh');
  msgInp.style('resize', 'vertical');

  // Submit button — big gold button like the "back" buttons elsewhere
  const btn = createButton('SEND');
  btn.parent(box);
  btn.style('align-self', 'flex-end');
  btn.style('padding', '0.8vh 3vw');
  btn.style('background', 'rgb(255,200,87)');               // gold
  btn.style('color', '#000');
  btn.style('border', '3px solid rgb(0,0,0)');
  btn.style('border-radius', '0');
  btn.style('font-family', '"Team Athletics Freeware", sans-serif');
  btn.style('font-size', vw(2));
  btn.style('line-height', vw(2));
  btn.style('cursor', 'pointer');
  btn.mousePressed(submitContactForm);

  // Success message (hidden by default)
  const success = createDiv('Thanks — I\'ll get back to you soon!');
  success.parent(box);
  success.style('display', 'none');
  success.style('color', '#000');
  success.style('font-family', '"Team Athletics Freeware", sans-serif');
  success.style('font-size', vw(2));
  success.style('text-align', 'center');
  success.style('margin-top', 'auto');
  success.style('margin-bottom', 'auto');

  // Store references for show/hide/reset
  contactForm._box = box;
  contactForm._nameInp = nameInp;
  contactForm._emailInp = emailInp;
  contactForm._msgInp = msgInp;
  contactForm._btn = btn;
  contactForm._success = success;

  contactForm.hide();

  // Close only when clicking the backdrop itself (not the box or form fields).
  // p5.js mouseClicked() does not stop propagation, so use native listeners
  // with target checks instead.
  contactForm.elt.addEventListener('click', function (e) {
    if (e.target === contactForm.elt) {
      contactMode = false;
      contactForm.hide();
    }
  });
  // Prevent clicks inside the box from bubbling up to the backdrop
  box.elt.addEventListener('click', function (e) {
    e.stopPropagation();
  });
}

// ── Links overlay (p5.js DOM overlay, no separate CSS) ───────
// Mirrors createContactForm(): build the DOM once in setup(), then
// show/hide it from draw() based on linksMode. Real <a> anchors replace
// the old WEBGL-textured buffer + manual hit-testing that kept drifting.
function createLinks() {
  // Full-screen backdrop
  linksPanel = createDiv('');
  linksPanel.style('position', 'fixed');
  linksPanel.style('left', '0');
  linksPanel.style('top', '0');
  linksPanel.style('width', '100vw');
  linksPanel.style('height', '100vh');
  linksPanel.style('background', 'rgba(64,224,208,0.88)'); // tTurquoise
  linksPanel.style('display', 'flex');
  linksPanel.style('align-items', 'center');
  linksPanel.style('justify-content', 'center');
  linksPanel.style('z-index', '10000');
  linksPanel.style('pointer-events', 'auto');

  // Centered box (80 % × 62 %) with magenta border and turquoise fill,
  // matching the project/bio boxes
  linksBox = createDiv('');
  linksBox.parent(linksPanel);
  linksBox.style('width', '80vw');
  linksBox.style('height', '62vh');
  linksBox.style('border', '4px solid rgb(255,0,255)');     // magenta
  linksBox.style('box-sizing', 'border-box');
  linksBox.style('background', 'rgb(64,224,208)');          // turquoise
  linksBox.style('display', 'flex');
  linksBox.style('flex-direction', 'column');
  linksBox.style('padding', '2vw');
  linksBox.style('position', 'relative');
  linksBox.style('overflow', 'auto');
  linksBox.style('font-family', '"Team Athletics Freeware", sans-serif');

  // "Links" title (Team Athletics font, gold) — size set by sizeLinksToFill()
  linksTitle = createDiv('Links');
  linksTitle.parent(linksBox);
  linksTitle.style('color', 'rgb(255,200,87)');             // gold
  linksTitle.style('font-family', '"Team Athletics Freeware", sans-serif');
  linksTitle.style('line-height', '1.2');
  linksTitle.style('margin-bottom', '0.4em');
  linksTitle.style('flex-shrink', '0');

  // Close "X" button (top-right corner of the box)
  const closeBtn = createDiv('✕');
  closeBtn.parent(linksBox);
  closeBtn.style('position', 'absolute');
  closeBtn.style('top', '1vw');
  closeBtn.style('right', '1.5vw');
  closeBtn.style('font-size', '24px');
  closeBtn.style('cursor', 'pointer');
  closeBtn.style('color', '#000');
  closeBtn.style('font-family', 'sans-serif');
  closeBtn.style('line-height', '1');
  closeBtn.style('user-select', 'none');
  closeBtn.mouseClicked(() => { linksMode = false; });

  // Each link is a real <a> anchor: native navigation, gold hover, always
  // underlined — matching the old overlay's look. Font size is computed by
  // sizeLinksToFill() so the longest link fills the box's content width.
  for (const link of LINKS) {
    if (!link.url) continue;
    const a = createA(link.url, link.label, '_blank');
    a.parent(linksBox);
    a.attribute('rel', 'noopener');
    a.style('display', 'block');
    a.style('flex-shrink', '0'); // keep full size so the box scrolls instead
    a.style('color', '#000');
    a.style('text-decoration', 'underline');
    a.style('text-decoration-thickness', '1px');
    a.style('text-decoration-color', 'rgba(0,0,0,0.63)'); // old 160-alpha underline
    a.style('text-underline-offset', '0.25em');
    a.style('white-space', 'nowrap'); // links must not wrap when auto-sized
    a.style('cursor', 'pointer');
    linkEls.push(a);
    // Hover styling via JS listeners (no CSS file needed)
    a.elt.addEventListener('mouseenter', () => {
      a.style('color', 'rgb(255,200,87)');              // gold
      a.style('text-decoration-thickness', '3px');
      a.style('text-decoration-color', '#000');
    });
    a.elt.addEventListener('mouseleave', () => {
      a.style('color', '#000');
      a.style('text-decoration-thickness', '1px');
      a.style('text-decoration-color', 'rgba(0,0,0,0.63)');
    });
    // Close the overlay when a link is clicked (the new tab still opens
    // natively — this listener does not preventDefault).
    a.elt.addEventListener('click', () => { linksMode = false; });
  }

  sizeLinksToFill(); // size the links to fill the box's available width
  linksPanel.hide();
  linksVisible = false;

  // Close only when clicking the backdrop itself (not the box / links).
  linksPanel.elt.addEventListener('click', function (e) {
    if (e.target === linksPanel.elt) {
      linksMode = false;
    }
  });
  // Prevent clicks inside the box from bubbling up to the backdrop
  linksBox.elt.addEventListener('click', function (e) {
    e.stopPropagation();
  });
}

// ── Shader panel (p5.js DOM, code-forward monospace style) ────
// Full-screen backdrop + a dark editor-style box listing every registered
// shader with a load/unload toggle and an editable VERT/FRAG source view.
function createShadersPanel() {
  // Full-screen backdrop (dark, editor-like)
  shaderPanel = createDiv('');
  shaderPanel.style('position', 'fixed');
  shaderPanel.style('left', '0');
  shaderPanel.style('top', '0');
  shaderPanel.style('width', '100vw');
  shaderPanel.style('height', '100vh');
  shaderPanel.style('background', 'rgba(8,10,14,0.92)');
  shaderPanel.style('display', 'flex');
  shaderPanel.style('align-items', 'center');
  shaderPanel.style('justify-content', 'center');
  shaderPanel.style('z-index', '10000');
  shaderPanel.style('pointer-events', 'auto');
  shaderPanel.style('font-family', "'Consolas', 'Menlo', 'Courier New', monospace");

  // Centered box styled like a code editor (near-black, mono, magenta accents)
  const box = createDiv('');
  box.parent(shaderPanel);
  box.style('width', '86vw');
  box.style('max-width', '1100px');
  box.style('height', '80vh');
  box.style('border', '3px solid rgb(255,0,255)');   // magenta
  box.style('box-sizing', 'border-box');
  box.style('background', 'rgb(12,14,18)');           // editor background
  box.style('display', 'flex');
  box.style('flex-direction', 'column');
  box.style('padding', '2vw');
  box.style('position', 'relative');
  box.style('overflow', 'auto');
  box.style('color', '#E8E8EE');

  // Title bar (mono, gold)
  const title = createDiv('▚ SHADERS');
  title.parent(box);
  title.style('color', 'rgb(255,200,87)');            // gold
  title.style('font-family', "'Consolas', 'Menlo', 'Courier New', monospace");
  title.style('font-size', '28px');
  title.style('line-height', '1.2');
  title.style('margin-bottom', '0.4em');
  title.style('flex-shrink', '0');
  title.style('user-select', 'none');

  // Close "X" button (top-right corner of the box)
  const closeBtn = createDiv('✕');
  closeBtn.parent(box);
  closeBtn.style('position', 'absolute');
  closeBtn.style('top', '1vw');
  closeBtn.style('right', '1.5vw');
  closeBtn.style('font-size', '22px');
  closeBtn.style('cursor', 'pointer');
  closeBtn.style('color', '#E8E8EE');
  closeBtn.style('font-family', 'sans-serif');
  closeBtn.style('line-height', '1');
  closeBtn.style('user-select', 'none');
  closeBtn.elt.addEventListener('click', (e) => { e.stopPropagation(); shaderMode = false; });

  // shader list area (each entry: name, description, load/unload button)
  shaderListBox = createDiv('');
  shaderListBox.parent(box);
  shaderListBox.style('flex-shrink', '0');
  shaderListBox.style('margin-bottom', '1em');

  for (const def of SHADERS) {
    const row = createDiv('');
    row.parent(shaderListBox);
    row.style('display', 'flex');
    row.style('align-items', 'center');
    row.style('gap', '1em');
    row.style('margin-bottom', '0.5em');
    row.style('padding', '0.5em');
    row.style('border', '1px solid rgba(255,0,255,0.4)');
    row.style('background', 'rgba(0,0,0,0.35)');
    row.style('cursor', 'pointer');
    row.style('user-select', 'none');

    const info = createDiv('');
    info.parent(row);
    info.style('flex', '1');

    const name = createDiv(def.name + ' — ' + def.description);
    name.parent(info);
    name.style('color', '#7CF5FF');                   // turquoise
    name.style('font-size', '15px');

    const status = createDiv('');
    status.parent(info);
    status.style('color', '#8B8B9E');
    status.style('font-size', '12px');

    const toggleBtn = createDiv('LOAD');
    toggleBtn.parent(row);
    toggleBtn.style('border', '2px solid #7CF5FF');
    toggleBtn.style('color', '#0A0E12');
    toggleBtn.style('background', '#7CF5FF');
    toggleBtn.style('padding', '0.4em 1.2em');
    toggleBtn.style('font-family', "'Consolas', 'Menlo', 'Courier New', monospace");
    toggleBtn.style('cursor', 'pointer');
    toggleBtn.style('flex-shrink', '0');

    // row click → show this shader's source in the editors below
    row.elt.addEventListener('click', () => {
      selectShaderForEdit(def.id);
    });

    // the load/unload toggle (stop propagation so it doesn't also select)
    toggleBtn.elt.addEventListener('click', function (e) {
      e.stopPropagation();
      if (activeShaderId === def.id) {
        unloadShader(def.id);
      } else {
        loadShader(def.id);
      }
      refreshShaderPanel();
    });

    def._row = row;
    def._status = status;
    def._toggleBtn = toggleBtn;
  }

  // editor labels
  const labels = createDiv('');
  labels.parent(box);
  labels.style('display', 'flex');
  labels.style('gap', '1em');
  labels.style('flex-shrink', '0');

  const vertLabel = createDiv('VERT');
  vertLabel.parent(labels);
  vertLabel.style('flex', '1');
  vertLabel.style('color', '#FF5C8A');
  vertLabel.style('font-size', '12px');

  const fragLabel = createDiv('FRAG');
  fragLabel.parent(labels);
  fragLabel.style('flex', '1');
  fragLabel.style('color', '#FF5C8A');
  fragLabel.style('font-size', '12px');

  // editor textareas (editable shader source)
  const editors = createDiv('');
  editors.parent(box);
  editors.style('display', 'flex');
  editors.style('gap', '1em');
  editors.style('flex', '1');
  editors.style('min-height', '0');

  function styleEditor(ta) {
    ta.style('flex', '1');
    ta.style('width', '100%');
    ta.style('min-width', '0');
    ta.style('background', '#0A0C10');
    ta.style('color', '#D6E6E8');
    ta.style('border', '1px solid rgba(255,200,87,0.3)');
    ta.style('padding', '0.6em');
    ta.style('font-family', "'Consolas', 'Menlo', 'Courier New', monospace");
    ta.style('font-size', '13px');
    ta.style('line-height', '1.4');
    ta.style('white-space', 'pre');
    ta.style('resize', 'none');
    ta.style('overflow', 'auto');
    ta.attribute('spellcheck', 'false');
  }

  shaderVertBox = createElement('textarea');
  shaderVertBox.parent(editors);
  styleEditor(shaderVertBox);

  shaderFragBox = createElement('textarea');
  shaderFragBox.parent(editors);
  styleEditor(shaderFragBox);

  // status line (compile results / errors)
  shaderStatusLine = createDiv('');
  shaderStatusLine.parent(box);
  shaderStatusLine.style('flex-shrink', '0');
  shaderStatusLine.style('margin-top', '0.6em');
  shaderStatusLine.style('font-size', '12px');
  shaderStatusLine.style('white-space', 'pre-wrap');
  shaderStatusLine.style('color', '#8B8B9E');

  // button row: Compile & Apply, Reset, plus a hint
  const btnRow = createDiv('');
  btnRow.parent(box);
  btnRow.style('display', 'flex');
  btnRow.style('gap', '1em');
  btnRow.style('flex-shrink', '0');
  btnRow.style('margin-top', '0.6em');

  function styleBtn(el) {
    el.style('border', '2px solid rgb(255,200,87)');
    el.style('color', '#0A0E12');
    el.style('background', 'rgb(255,200,87)');
    el.style('padding', '0.5em 1.5em');
    el.style('font-family', "'Consolas', 'Menlo', 'Courier New', monospace");
    el.style('cursor', 'pointer');
  }

  const applyBtn = createDiv('COMPILE & APPLY');
  applyBtn.parent(btnRow);
  styleBtn(applyBtn);
  applyBtn.elt.addEventListener('click', (e) => {
    e.stopPropagation();
    const def = SHADERS.find(s => s.id === selectedShaderId) || SHADERS[0];
    if (!def) return;
    // pull the edited source from the textareas back into the registry
    def.vert = shaderVertBox.elt.value;
    def.frag = shaderFragBox.elt.value;
    loadShader(def.id); // recompile + (re)activate; errors land in status line
    refreshShaderPanel();
  });

  const resetBtn = createDiv('RESET SOURCE');
  resetBtn.parent(btnRow);
  styleBtn(resetBtn);
  resetBtn.style('background', 'transparent');
  resetBtn.style('color', 'rgb(255,200,87)');
  resetBtn.elt.addEventListener('click', (e) => {
    e.stopPropagation();
    const def = SHADERS.find(s => s.id === selectedShaderId) || SHADERS[0];
    if (!def || !def._defaultVert) return;
    def.vert = def._defaultVert;
    def.frag = def._defaultFrag;
    shaderVertBox.elt.value = def.vert;
    shaderFragBox.elt.value = def.frag;
    if (shaderStatusLine) {
      shaderStatusLine.html('○ source restored to default.');
      shaderStatusLine.style('color', '#8B8B9E');
    }
  });

  const hint = createDiv('click a shader row to inspect/edit · one filter active at a time');
  hint.parent(btnRow);
  hint.style('margin-left', 'auto');
  hint.style('align-self', 'center');
  hint.style('color', '#5A5A6E');
  hint.style('font-size', '11px');

  // store default source on each def so "RESET SOURCE" can restore them
  for (const def of SHADERS) {
    def._defaultVert = def.vert;
    def._defaultFrag = def.frag;
  }

  // Select the first shader by default so the editor/buttons have a target.
  if (SHADERS.length > 0) {
    selectShaderForEdit(SHADERS[0].id);
  }

  shaderPanel.hide();

  // Close only when clicking the backdrop itself (not the box / controls).
  shaderPanel.elt.addEventListener('click', function (e) {
    if (e.target === shaderPanel.elt) {
      shaderMode = false;
    }
  });
  // Prevent clicks inside the box from bubbling up to the backdrop
  box.elt.addEventListener('click', function (e) {
    e.stopPropagation();
  });
  refreshShaderPanel(); // all shaders start "○ off" until the user loads one
}

// Show a registered shader's current source in the panel editors.
function selectShaderForEdit(id) {
  selectedShaderId = id;
  const def = SHADERS.find(s => s.id === id);
  if (!def) return;
  shaderVertBox.elt.value = def.vert;
  shaderFragBox.elt.value = def.frag;
  if (shaderStatusLine) {
    shaderStatusLine.html('editing ' + def.name + ' — COMPILE & APPLY to reload.');
    shaderStatusLine.style('color', '#8B8B9E');
  }
  refreshShaderPanel();
}

// Update the per-shader status text + toggle button label to match state.
function refreshShaderPanel() {
  for (const def of SHADERS) {
    const loaded = activeShaderId === def.id;
    if (def._status) {
      def._status.html(loaded ? '● LOADED' : '○ off');
    }
    if (def._toggleBtn) {
      def._toggleBtn.html(loaded ? 'UNLOAD' : 'LOAD');
    }
  }
}

// Size the link text so the longest link fills the box's available content
// width (minus horizontal padding), and cap it so the whole list still fits
// vertically. Uses the p5 canvas's header font for measurement so it tracks
// the DOM's @font-face copy of the same TTF.
function sizeLinksToFill() {
  if (!linksBox || linkEls.length === 0) return;

  // measure the longest label at a 100px reference size
  projectOverlay.textFont(header);
  projectOverlay.textSize(100);
  let maxW = 0;
  for (const a of linkEls) {
    const w = projectOverlay.textWidth(a.elt.textContent);
    if (w > maxW) maxW = w;
  }
  if (maxW <= 0) return;

  // available content width: 80vw box minus 2vw padding on each side
  const contentW = 0.80 - 0.04;
  const widthFit = (contentW * window.innerWidth / maxW) * 100;

  // vertical fit: title (~1.2em + margin) plus each link at 1.5em line height,
  // all inside the 62vh box (minus top/bottom padding)
  const boxH = 0.62 * window.innerHeight;
  const padV = 0.02 * window.innerWidth; // 2vw padding
  const titleH = widthFit * (1.2 + 0.4);  // title line-height + 0.4em margin
  const heightFit = (boxH - padV * 2 - titleH) / (linkEls.length * 1.5);

  const fontSize = Math.max(10, Math.min(widthFit, heightFit));

  for (const a of linkEls) {
    a.style('font-size', fontSize + 'px');
    a.style('line-height', fontSize * 1.5 + 'px');
  }
  if (linksTitle) {
    linksTitle.style('font-size', fontSize + 'px');
    linksTitle.style('line-height', fontSize * 1.2 + 'px');
  }
}

function submitContactForm() {
  const cf = contactForm;
  if (!cf) return;
  const name = cf._nameInp.value();
  const email = cf._emailInp.value();
  const msg = cf._msgInp.value();
  if (!name || !email || !msg) return;

  // Disable button while sending
  cf._btn.attribute('disabled', '');
  cf._btn.html('SENDING…');

  fetch(FORMSPREE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify({ name, _replyto: email, message: msg })
  }).then(res => {
    if (res.ok) {
      cf._box.style('display', 'none');
      cf._success.style('display', 'block');
      // Auto-close after 3 seconds
      setTimeout(() => {
        contactMode = false;
        contactForm.hide();
        cf._box.style('display', 'flex');   // restore for next open
        cf._success.style('display', 'none');
        cf._nameInp.value('');
        cf._emailInp.value('');
        cf._msgInp.value('');
      }, 3000);
    } else {
      alert('Something went wrong. Please try again or email me directly.');
    }
  }).catch(() => {
    alert('Network error. Please try again.');
  }).finally(() => {
    cf._btn.removeAttribute('disabled');
    cf._btn.html('SEND');
  });
}

// Render a 2D overlay buffer as a full-screen textured plane at exactly 1:1.
// The default p5 WEBGL camera places the eye at z=800, so a plane drawn at
// z=250 is only 550 world units away — perspective magnifies it by 800/550
// (~1.45x) and shifts it, breaking every mouse hit-test on overlay content
// (back button, video thumbnails, etc.). Drawing the plane under an
// orthographic projection maps buffer pixels 1:1 to screen pixels.
function drawOverlayPlane(g) {
  push();
  ortho(-width / 2, width / 2, -height / 2, height / 2, 0, width + height + 800);
  translate(0, 0, 250); // keep z=250 for depth layering above the cubes
  noStroke();
  fill(255); // prevent texture tinting from leaked WEBGL fill state
  texture(g);
  plane(width, height);
  // unbind texture so it doesn't leak into subsequent WEBGL shapes
  if (_renderer && _renderer._tex !== undefined) _renderer._tex = null;
  pop();
  perspective(); // restore the default perspective camera for the 3D scene
}

// Build a deterministic collage of tiles filling (x, y, w, h). The box is
// recursively split along its longer side, then tiles are paired with images
// sorted by aspect ratio so every image is cover-cropped as little as possible.
function buildCollageTiles(images, x, y, w, h) {
  const imgs = images.filter(img => img && img.width > 0 && img.height > 0);
  if (imgs.length === 0) return [];
  const rects = [];
  (function split(count, rx, ry, rw, rh, depth) {
    if (count <= 1) {
      rects.push({ x: rx, y: ry, w: rw, h: rh });
      return;
    }
    const first = Math.ceil(count / 2);
    const second = count - first;
    // Slight alternating bias breaks up grids into a more collage-like mosaic.
    const bias = depth % 2 === 0 ? 0.07 : -0.07;
    const frac = Math.min(0.75, Math.max(0.25, first / count + bias));
    if (rw >= rh) {
      const cutW = rw * frac;
      split(first, rx, ry, cutW, rh, depth + 1);
      split(second, rx + cutW, ry, rw - cutW, rh, depth + 1);
    } else {
      const cutH = rh * frac;
      split(first, rx, ry, rw, cutH, depth + 1);
      split(second, rx, ry + cutH, rw, rh - cutH, depth + 1);
    }
  })(imgs.length, x, y, w, h, 0);

  const tiles = rects.slice().sort((a, b) => (a.w / a.h) - (b.w / b.h));
  const sortedImgs = imgs.slice().sort((a, b) => (a.width / a.height) - (b.width / b.height));
  return tiles.map((tile, i) => ({
    img: sortedImgs[i],
    x: tile.x, y: tile.y, w: tile.w, h: tile.h,
  }));
}

function scrollProjectBy(dy) {
  projectScrollY = constrain(projectScrollY + dy, 0, projectScrollMax);
  if (projectTextBox) projectTextBox.elt.scrollTop = projectScrollY;
}

function scrollBioBy(dy) {
  bioScrollY = constrain(bioScrollY + dy, 0, bioScrollMax);
}

function getExitBackRect() {
  const w = width * 0.15;
  const h = height * 0.12;
  const cx = galleryMode ? width * 0.10 : width / 2;
  const cy = galleryMode ? height * 0.5 : height * 0.1;
  return { x: cx - w / 2, y: cy - h / 2, w, h };
}

function projectHitsExitBack(project) {
  if (!project) return false;
  const name = String(project.name || '').trim().toLowerCase().replace(/[’‘]/g, "'");
  return name === 'the beacon at nike' || name === "it's lit";
}

// Wrap a string to lines using the main canvas's current font/size.
function wrapCanvasLines(str, maxW) {
  const out = [];
  if (!str) return out;
  for (const raw of String(str).split('\n')) {
    const words = raw.trim().split(/\s+/).filter(Boolean);
    if (!words.length) continue;
    let line = words[0];
    for (let i = 1; i < words.length; i++) {
      const test = line + ' ' + words[i];
      if (textWidth(test) > maxW && line) {
        out.push(line);
        line = words[i];
      } else {
        line = test;
      }
    }
    out.push(line);
  }
  return out;
}

function handleProjectHitBound(b, proj) {
  if (!b) return;
  if (b.type === 'videothumb' && proj && proj.video) {
    // keep projectMode true so dismissing the video returns to this modal
    showProjectVideo(proj.video);
    return;
  }
  if (b.type === 'external-link' && proj && proj.video) {
    window.open(proj.video, '_blank', 'noopener');
    return;
  }
  if (b.type === 'scroll-up') {
    scrollProjectBy(-projectScrollPage);
  } else if (b.type === 'scroll-down') {
    scrollProjectBy(projectScrollPage);
  }
}

function handleProjectOverlayClick(x, y) {
  if (!projectMode || selectedProjectId < 0) return;
  // Check image/video/scroll bounds (same as mouseClicked)
  const proj = projects[selectedProjectId];
  for (let b of imageBounds) {
    if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) {
      handleProjectHitBound(b, proj);
      return;
    }
  }
  // plain click inside description: do nothing (matches existing behavior)
}

function hideProjectTextLayer() {
  if (!projectTextBox) return;
  projectTextBox.style('display', 'none');
  projectTextBox.style('pointer-events', 'none');
  projectTextBox.elt.scrollTop = 0;
  projectTextHTML = '';
  projectTextBox.elt.innerHTML = '';
}

function syncProjectTextLayer({ x, y, w, h, totalH, scrollY, html }) {
  if (!projectTextBox) return;

  // Position the selectable box over the description area.
  projectTextBox.style('display', 'block');
  projectTextBox.style('left', x + 'px');
  projectTextBox.style('top', y + 'px');
  projectTextBox.style('width', w + 'px');
  projectTextBox.style('height', h + 'px');
  projectTextBox.style('pointer-events', 'auto');

  // Don't rebuild DOM while the user is actively selecting text inside it.
  const sel = window.getSelection();
  const hasSelection = sel && sel.toString().length > 0 &&
    projectTextBox.elt.contains(sel.anchorNode);

  const key = html;
  if (!hasSelection && key !== projectTextHTML) {
    projectTextBox.elt.innerHTML = `<div style="position:relative;width:${w}px;height:${Math.max(totalH, h)}px;">${html}</div>`;
    projectTextHTML = key;
  } else if (!hasSelection) {
    // keep height in sync (e.g. after resize) without destroying selection
    const inner = projectTextBox.elt.firstElementChild;
    if (inner) {
      inner.style.width = w + 'px';
      inner.style.height = Math.max(totalH, h) + 'px';
    }
  }

  // Sync scroll position (avoid feedback loops)
  const desired = Math.max(0, Math.min(scrollY, Math.max(0, totalH - h)));
  if (Math.abs(projectTextBox.elt.scrollTop - desired) > 1) {
    projectTextBox.elt.scrollTop = desired;
  }
}

// Position pooled <a> anchors over the inline description links drawn on the
// canvas this frame. Rects are in overlay-buffer coordinates, which map 1:1
// to screen pixels (the overlay is drawn under an ortho projection). Anchors
// are invisible (the gold/underline text is painted on the canvas) but receive
// clicks and open the link in a new tab. Reuses existing elements each frame.
function syncProjectLinks(rects) {
  if (!projectLinkLayer) return;
  // grow the pool if needed
  while (projectLinkEls.length < rects.length) {
    const a = createA('#', '', '_blank');
    a.parent(projectLinkLayer);
    a.style('position', 'absolute');
    a.style('display', 'block');
    a.style('cursor', 'pointer');
    a.style('color', 'transparent'); // text is drawn on the canvas below
    a.style('text-decoration', 'none');
    a.style('pointer-events', 'auto'); // layer is pointer-events:none
    a.elt.addEventListener('click', (e) => e.stopPropagation());
    projectLinkEls.push(a);
  }
  for (let i = 0; i < projectLinkEls.length; i++) {
    const a = projectLinkEls[i];
    if (i < rects.length) {
      const r = rects[i];
      a.attribute('href', r.url);
      a.elt.textContent = r.label; // invisible but readable by screen readers
      a.style('left', r.x + 'px');
      a.style('top', r.y + 'px');
      a.style('width', r.w + 'px');
      a.style('height', r.h + 'px');
      a.style('display', 'block');
    } else {
      a.style('display', 'none'); // hide unused pooled anchors
    }
  }
}

// Count how many lines `str` wraps to inside a maxW-wide box, using the
// currently set font/size on the main canvas. Same WORD-wrap logic as p5's
// textWrap(WORD) used when the blurb is drawn.
function wrappedLineCount(str, maxW) {
  if (!str.trim()) return 0;
  let lines = 0;
  for (const ln of str.split('\n')) {
    if (!ln.trim()) continue;
    const words = ln.split(' ');
    let lineCount = 1;
    let lineW = 0;
    for (const word of words) {
      const wordW = textWidth(word + ' ');
      if (lineW + wordW > maxW && lineW > 0) {
        lineCount++;
        lineW = wordW;
      } else {
        lineW += wordW;
      }
    }
    lines += lineCount;
  }
  return lines;
}

// Compute the main bio-blurb box so its height hugs the wrapped text instead
// of being a fixed fraction of the viewport. The text size scales with width,
// so the box automatically scales up/down with the viewport.
function getMainBox() {
  const w = width * 0.8;
  const textSizeV = width * 0.1;
  const lineH = width * 0.1;           // textLeading
  const textBoxW = width * 0.7;        // box the text is wrapped in
  textFont(header);
  textSize(textSizeV);
  const lines = wrappedLineCount(bioBlurb, textBoxW);
  const textH = lines * lineH;
  // height = text height + padding, but keep a sane minimum and never exceed
  // the old fixed 0.8*height box
  const h = constrain(textH + lineH * 0.6, height * 0.3, height * 0.8);
  return { w, h };
}

// ── Shader helpers ────────────────────────────────────────────
// Compile a shader from source strings with error capture. p5's friendly-error
// reporting is a no-op in the minified build, so we read the GL info logs
// directly after forcing the compile. Returns { shader, error }.
function compileShaderSources(vertSrc, fragSrc) {
  let shader = null;
  let error = null;
  try {
    shader = createShader(vertSrc, fragSrc);
    shader.init(); // force compile now so we can read the info logs
  } catch (e) {
    error = String(e && e.message || e);
  }
  if (shader) {
    // init() returns null on compile failure; p5 also logs via _friendlyError
    // (a no-op here), so sniff the actual GL info log for the message.
    const renderer = shader._renderer;
    const gl = renderer && renderer.GL;
    const vertLog = gl && shader._vertShader !== -1 ? gl.getShaderInfoLog(shader._vertShader) : null;
    const fragLog = gl && shader._fragShader !== -1 ? gl.getShaderInfoLog(shader._fragShader) : null;
    const merged = [vertLog, fragLog].filter(Boolean).join('\n').trim();
    if (merged) error = error ? error + '\n' + merged : merged;
    if (error) shader = null; // treat as failed so it isn't applied
  }
  return { shader, error };
}

// Compile (and cache) the current source for a registered shader.
function loadShader(id) {
  const def = SHADERS.find(s => s.id === id);
  if (!def) return;
  const { shader, error } = compileShaderSources(def.vert, def.frag);
  if (shader) {
    shaderCache[id] = shader;
    activeShaderId = id; // one active filter at a time
    if (shaderStatusLine) {
      shaderStatusLine.html('✓ ' + def.name + ' compiled and loaded.');
      shaderStatusLine.style('color', '#7CFF9B');
    }
  } else if (shaderStatusLine) {
    shaderStatusLine.html('✗ ' + def.name + ' compile failed:\n' + error);
    shaderStatusLine.style('color', '#FF6B6B');
  }
}

// Unload the active shader (or a specific id), removing the filter pass.
function unloadShader(id) {
  if (id === undefined) id = activeShaderId;
  if (shaderCache[id]) {
    delete shaderCache[id]; // let p5's shader be garbage collected
  }
  if (activeShaderId === id) activeShaderId = null;
  const def = SHADERS.find(s => s.id === id);
  if (shaderStatusLine && def) {
    shaderStatusLine.html('○ ' + def.name + ' unloaded.');
    shaderStatusLine.style('color', '#B8B8C8');
  }
}

function draw() {
  background(0);
  mainBox = getMainBox(); // recompute before the particle bounce pass uses it

  // Browser back-button support: whenever the page leaves its default state,
  // record a history entry so a popstate (back press) resets the page instead
  // of leaving. Runs before the videoMode early-return so it tracks every frame.
  if (!isDefaultState()) {
    if (!historyPushed) {
      history.pushState({ p5back: true }, '');
      historyPushed = true;
    }
  } else if (historyPushed) {
    historyPushed = false;
    // If we're back in the default state while a pushed entry is still current
    // (e.g. the on-canvas "back" button was pressed), drop that stale entry so
    // the browser back button truly leaves from the default state.
    if (history.state && history.state.p5back) {
      history.go(-1);
    }
  }

  // When a full-screen video is playing, show loading text or keep canvas black
  if (videoMode) {
    if (!videoLoaded) {
      fill(255, 0, 255); // magenta
      noStroke();
      textFont(header);
      textAlign(CENTER, CENTER);
      textSize(min(width * 0.08, 80));
      text('LOADING', 0, 0);
    }
    return;
  }

  lights();
  particles.forEach(e => {
    e.update();
    e.show();
  });
  // clear any texture bound by cube rendering so UI rects aren't textured
  if (_renderer && _renderer._tex !== undefined) _renderer._tex = null;
  
  //checkForMouseHoverOvercube();

  // resolve collisions
  for (let i = 0; i < particles.length; i++) {
    for (let j = i + 1; j < particles.length; j++) {
      resolveCollision(particles[i], particles[j]);
    }
  }
  // mouse hitbox: floating cubes bounce off the cursor with the same logic
  handleMouseHitbox();
  //main content box (height hugs the wrapped blurb; see getMainBox())
  push();
  strokeWeight(4);
  noStroke();
  fill(magenta);
  rectMode(CENTER);
  rect(0, 0, mainBox.w, mainBox.h);
  textAlign(CENTER, CENTER)
  textSize(width * 0.1);
  textLeading(width * 0.1);        // line spacing
  textWrap(WORD);
  const textBoxW = width * 0.7;
  fill(0); //text color
  text(bioBlurb, 0, 0, textBoxW); // draw wrapped text in box with given width
  pop();  


  // Corner nav buttons are inactive while the project gallery/thumbnails or
  // any full-size overlay/modal is open.
  const navDisabled = galleryMode || projectMode || bioMode || linksMode || contactMode;

  //work box
  const workCenterX = width * 0.10;
  const workCenterY = height * 0.10;
  const workW = width * 0.1125;
  const workH = height * 0.1125;
  const wleft = workCenterX - workW * 0.5;
  const wright = workCenterX + workW * 0.5;
  const wtop = workCenterY - workH * 0.5;
  const wbottom = workCenterY + workH * 0.5;
  wHovered = !navDisabled && mouseX >= wleft && mouseX <= wright && mouseY >= wtop && mouseY <= wbottom;
  push();
  // translate from center for webgl
  translate(-width/2 + workCenterX, -height/2 + workCenterY, 20);
  strokeWeight(4);
  stroke(turquoise);
  rectMode(CENTER);

  if (wHovered || galleryMode) {
    changeCubesToImages(true); //change cube faces to project images
    expandCubesToGrid(); //expand cubes into grid layout
    galleryMode = true;
    //showVimeoBackground();

    // hover enlargement on cubes in gallery mode (disabled while project is open)
    if (!projectMode) {
      const backRect = getExitBackRect();
      const overBack = galleryMode &&
        mouseX >= backRect.x && mouseX <= backRect.x + backRect.w &&
        mouseY >= backRect.y && mouseY <= backRect.y + backRect.h;
      let hoveredP = null;
      let hoveredDist = Infinity;
      for (let p of particles) {
        // Exclude the part of Beacon / It's lit hidden under the back button
        // from their hitboxes so the back button wins in that overlap area.
        if (overBack && projectHitsExitBack(projects[p.projectId])) continue;
        const d = dist(p.position.x, p.position.y, mouseX, mouseY);
        if (d < p.size * 0.7 && d < hoveredDist) {
          hoveredDist = d;
          hoveredP = p;
        }
      }
      if (hoveredP) {
        hoveredProjectId = hoveredP.projectId;
        const cols = ceil(sqrt(particles.length));
        const cellW = (width * 0.9) / cols;
        const cellH = (height * 0.9) / cols;
        const cellSize = min(cellW, cellH) * 0.8;
        hoveredP.size = lerp(hoveredP.size, cellSize * 1.4, 0.15);
      } else {
        hoveredProjectId = -1;
      }
    }
  }else{
    returnCubesToParticles(); // continuously shrink cubes back to original size
  }

  if (wHovered) {
    fill(gold);
  } else {
    fill(turquoise);
  }

   rect(0, 0, workW, workH);
  // label
  fill(0);
  noStroke();
  textAlign(CENTER, CENTER);
  textSize(width * 0.045);
  textLeading(width * 0.045);
  textWrap(WORD);
  text("WORK", 0, 0, workW);
  pop();

  //bio box (top-right, symmetric to WORK at top-left)
  const bioCenterX = width - width * 0.10;
  const bioCenterY = height * 0.10;
  const bioW = width * 0.1125;
  const bioH = height * 0.1125;
  const bleft = bioCenterX - bioW * 0.5;
  const bright = bioCenterX + bioW * 0.5;
  const btop = bioCenterY - bioH * 0.5;
  const bbottom = bioCenterY + bioH * 0.5;
  biohovered = !navDisabled && mouseX >= bleft && mouseX <= bright && mouseY >= btop && mouseY <= bbottom;
  push();
  // draw in WEBGL space (translate from center)
  translate(-width/2 + bioCenterX, -height/2 + bioCenterY, 20);
  strokeWeight(4);
  stroke(turquoise);
  rectMode(CENTER);
  if (biohovered) {
    fill(gold);
  } else {
    fill(turquoise);
  }
  rect(0, 0, bioW, bioH);

  // label
  fill(0);
  noStroke();
  textAlign(CENTER, CENTER);
  textSize(width * 0.045);
  textLeading(width * 0.045);
  textWrap(WORD);
  text("BIO", 0, 0, bioW);
  pop();

  //links box (bottom-right)
  const linksCenterX = width - width * 0.10;
  const linksCenterY = height - height * 0.10;
  const linksW = width * 0.1125;
  const linksH = height * 0.1125;
  const lleft = linksCenterX - linksW * 0.5;
  const lright = linksCenterX + linksW * 0.5;
  const ltop = linksCenterY - linksH * 0.5;
  const lbottom = linksCenterY + linksH * 0.5;
  linkshovered = !navDisabled && mouseX >= lleft && mouseX <= lright && mouseY >= ltop && mouseY <= lbottom;
  push();
  translate(-width/2 + linksCenterX, -height/2 + linksCenterY, 20);
  strokeWeight(4);
  stroke(turquoise);
  rectMode(CENTER);
  if (linkshovered) {
    fill(gold);
  } else {
    fill(turquoise);
  }
  rect(0, 0, linksW, linksH);

  fill(0);
  noStroke();
  textAlign(CENTER, CENTER);
  textSize(width * 0.0375);
  textLeading(width * 0.0375);
  textWrap(WORD);
  text("LINKS", 0, 0, linksW);
  pop();

  //contact box (bottom-left, symmetric to LINKS at bottom-right)
  const contactCenterX = width * 0.10;
  const contactCenterY = height - height * 0.10;
  const contactW = width * 0.1125;
  const contactH = height * 0.1125;
  const cleft = contactCenterX - contactW * 0.5;
  const cright = contactCenterX + contactW * 0.5;
  const ctop = contactCenterY - contactH * 0.5;
  const cbottom = contactCenterY + contactH * 0.5;
  contacthovered = !navDisabled && mouseX >= cleft && mouseX <= cright && mouseY >= ctop && mouseY <= cbottom;
  push();
  translate(-width/2 + contactCenterX, -height/2 + contactCenterY, 20);
  strokeWeight(4);
  stroke(turquoise);
  rectMode(CENTER);
  if (contacthovered) {
    fill(gold);
  } else {
    fill(turquoise);
  }
  rect(0, 0, contactW, contactH);

  fill(0);
  noStroke();
  textAlign(CENTER, CENTER);
  textSize(width * 0.0375);
  textLeading(width * 0.0375);
  textWrap(WORD);
  text("email", 0, 0, contactW);
  pop();

  // FX feature disabled for now (return to later)
  // //shader box (bottom-center) — opens the loadable/editable shader panel
  // const fxW = width * 0.1;
  // const fxH = height * 0.1;
  // const fxX = width / 2;
  // const fxY = height - height * 0.08;
  // const fleft = fxX - fxW * 0.5;
  // const fright = fxX + fxW * 0.5;
  // const ftop = fxY - fxH * 0.5;
  // const fbottom = fxY + fxH * 0.5;
  // shaderHovered = mouseX >= fleft && mouseX <= fright && mouseY >= ftop && mouseY <= fbottom;
  // push();
  // translate(-width/2 + fxX, -height/2 + fxY, 20);
  // strokeWeight(4);
  // stroke(turquoise);
  // rectMode(CENTER);
  // if (shaderHovered) {
  //   fill(gold);
  // } else {
  //   fill(turquoise);
  // }
  // rect(0, 0, fxW, fxH);
  //
  // fill(0);
  // noStroke();
  // textAlign(CENTER, CENTER);
  // textSize(width * 0.045);
  // textLeading(width * 0.045);
  // textWrap(WORD);
  // // label uses the global header font (like WORK/BIO/LINKS) — a generic
  // // family string like 'monospace' can't be resolved in WEBGL text mode
  // text('fx', 0, 0, fxW);
  // pop();
  shaderHovered = false;

  // Hover label: show the hovered project's title + subtitle over its cube.
  if (galleryMode && !projectMode && hoveredProjectId >= 0) {
    const hp = particles.find(p => p.projectId === hoveredProjectId);
    const hpProj = projects[hoveredProjectId];
    if (hp && hpProj) {
      const labelMaxW = Math.max(120, hp.size * 1.3);
      const titleSize = Math.max(width * 0.014, hp.size * 0.16);
      const titleLineH = titleSize * 1.12;
      const subtitleSize = Math.max(width * 0.009, hp.size * 0.085);
      const subtitleLineH = subtitleSize * 1.28;
      const stripMd = (s) => String(s || '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
      const hoverTitle = stripMd(hpProj.name).replace(/[‘’]/g, "'");
      const subText = stripMd(hpProj.subtitle).trim();

      push();
      ortho(-width / 2, width / 2, -height / 2, height / 2, 0, width + height + 800);
      translate(-width / 2 + hp.position.x, -height / 2 + hp.position.y, 400);
      textFont(header);
      textSize(titleSize);
      const titleLines = wrapCanvasLines(hoverTitle, labelMaxW);
      textFont(descFont);
      textSize(subtitleSize);
      const subtitleLines = subText ? wrapCanvasLines(subText, labelMaxW) : [];

      let widest = 0;
      textFont(header);
      textSize(titleSize);
      for (const ln of titleLines) widest = Math.max(widest, textWidth(ln));
      if (subtitleLines.length) {
        textFont(descFont);
        textSize(subtitleSize);
        for (const ln of subtitleLines) widest = Math.max(widest, textWidth(ln));
      }
      const padX = Math.max(10, hp.size * 0.07);
      const padY = Math.max(7, hp.size * 0.05);
      const gap = subtitleLines.length ? Math.max(3, hp.size * 0.025) : 0;
      const blockH = titleLines.length * titleLineH +
        (subtitleLines.length ? gap + subtitleLines.length * subtitleLineH : 0);

      noStroke();
      fill(0, 0, 0, 185);
      rectMode(CORNER);
      rect(-widest / 2 - padX, -blockH / 2 - padY, widest + padX * 2, blockH + padY * 2);

      textAlign(CENTER, TOP);
      let ty = -blockH / 2;
      fill(gold);
      textFont(header);
      textSize(titleSize);
      for (const ln of titleLines) {
        text(ln, 0, ty);
        ty += titleLineH;
      }
      if (subtitleLines.length) {
        ty += gap;
        fill(turquoise);
        textFont(descFont);
        textSize(subtitleSize);
        for (const ln of subtitleLines) {
          text(ln, 0, ty);
          ty += subtitleLineH;
        }
      }
      pop();
      perspective(); // restore default perspective camera for the 3D scene
    }
  }

  // exit button (appears centered when gallery/links/contact mode is active,
  // but never over an open project or bio — those have their own gold back button)
  if ((galleryMode || linksMode || contactMode) && !projectMode && !bioMode) {
    const exitRect = getExitBackRect();
    const exitBtnW = exitRect.w;
    const exitBtnH = exitRect.h;
    const exitX = exitRect.x + exitRect.w / 2;
    const exitY = exitRect.y + exitRect.h / 2;
    exitHovered = mouseX >= exitRect.x && mouseX <= exitRect.x + exitRect.w &&
                  mouseY >= exitRect.y && mouseY <= exitRect.y + exitRect.h;

    // When either overlapping cube is hovered (outside the button's own
    // hitbox), make the back button mostly transparent. When the button itself
    // is hovered, it becomes opaque gold.
    const overlapCubeHovered = galleryMode && hoveredProjectId >= 0 &&
      projectHitsExitBack(projects[hoveredProjectId]);
    const exitFaded = overlapCubeHovered && !exitHovered;

    push();
    // Render under an orthographic projection so the button is exactly 1:1 with
    // its hit box. z=400 keeps it in front of the overlay planes (z=250) and
    // inside the camera frustum; under perspective, z=400 magnifies the button
    // 2x (eye at z=800), making its hit box half the visual size.
    ortho(-width / 2, width / 2, -height / 2, height / 2, 0, width + height + 800);
    translate(-width/2 + exitX, -height/2 + exitY, 400);
    strokeWeight(4);
    stroke(exitFaded ? color(64, 224, 208, 135) : turquoise);
    rectMode(CENTER);
    fill(exitHovered ? gold : (exitFaded ? color(64, 224, 208, 80) : turquoise));
    rect(0, 0, exitBtnW, exitBtnH);

    // label
    fill(exitFaded ? color(0, 0, 0, 140) : color(0));
    noStroke();
    textAlign(CENTER, CENTER);
    textSize(width * 0.075);
    text("back", 0, 0);
    pop();
    perspective(); // restore the default perspective camera for the 3D scene
  } else {
    exitHovered = false;
  }

  // ── links overlay (p5.js DOM) — keep DOM visibility in sync with linksMode ──
  if (linksMode) {
    if (!linksVisible) {
      linksVisible = true;
      linksBox.elt.scrollTop = 0;   // restart at the top like the old overlay
      linksPanel.style('display', 'flex'); // flex (not .show()) so centering works
    }
  } else if (linksVisible) {
    linksVisible = false;
    linksPanel.hide();
  }

  //project box (drawn via 2D overlay for reliable positioning)
  if (projectMode && selectedProjectId >= 0) {
    imageBounds = []; // reset for this frame
    projectLinkRects = []; // reset inline-link rects for this frame
    const proj = projects[selectedProjectId];
    const boxW = width * 0.9;    // 90% of the viewport
    const boxH = height * 0.9;   // nearly full-screen project modal
    const boxX = (width - boxW) / 2;
    const boxY = (height - boxH) / 2;
    // Scale all project-window typography by the box's width change, so the
    // text grows automatically if the window is ever widened further. The
    // larger 0.8 baseline keeps text smaller inside the bigger 90% modal.
    const boxScale = boxW / (width * 0.8);
    // Viewport-aware type scale: below 1000px wide, don't let the font shrink
    // proportionally with the window — hold it at the size it would be at
    // 1000px so text stays readable on small screens. At >= 1000px it's 1,
    // so larger viewports are completely unchanged.
    const typeScale = Math.max(width, 1000) / width;
    const margin = width * 0.04 * boxScale;
    const descMargin = width * 0.07 * boxScale; // bigger margin for description
    projectBox = { x: boxX, y: boxY, w: boxW, h: boxH };

    const g = projectOverlay;
    g.clear();

    // dimmed backdrop covering entire screen
    // draw an opaque dark base first so semi-transparent teal doesn't pick up
    // colors from UI/buttons behind the overlay (which made it look greenish/yellow)
    g.noStroke();
    g.fill(0);
    g.rect(0, 0, width, height);
    g.fill(tTurquoise);
    g.rect(0, 0, width, height);

    // ── collage background (clipped to the inside of the modal box) ──
    const collageImages = [];
    if (projectImages[selectedProjectId]) collageImages.push(projectImages[selectedProjectId]);
    for (const img of (projectMoreImages[selectedProjectId] || [])) {
      if (img) collageImages.push(img);
    }
    const seenCollage = new Set();
    const uniqueCollageImages = collageImages.filter(img => {
      if (!img || seenCollage.has(img)) return false;
      seenCollage.add(img);
      return true;
    });
    g.push();
    g.drawingContext.save();
    g.drawingContext.beginPath();
    g.drawingContext.rect(boxX, boxY, boxW, boxH);
    g.drawingContext.clip();
    // dark teal base so transparent/unloaded areas still read as the modal
    g.noStroke();
    g.fill(15, 50, 48);
    g.rect(boxX, boxY, boxW, boxH);
    const collageTiles = buildCollageTiles(uniqueCollageImages, boxX, boxY, boxW, boxH);
    for (const tile of collageTiles) {
      const img = tile.img;
      const imgAspect = img.width / img.height;
      const tileAspect = tile.w / tile.h;
      let sx = 0, sy = 0, sw = img.width, sh = img.height;
      if (imgAspect > tileAspect) {
        sw = img.height * tileAspect;
        sx = (img.width - sw) / 2;
      } else {
        sh = img.width / tileAspect;
        sy = (img.height - sh) / 2;
      }
      g.image(img, tile.x, tile.y, tile.w, tile.h, sx, sy, sw, sh);
    }
    g.drawingContext.restore();
    g.pop();

    // centered border (drawn over the collage)
    g.strokeWeight(4);
    g.stroke(magenta);
    g.noFill();
    g.rect(boxX, boxY, boxW, boxH);

    // gold "back" button — styled like the WORK/BIO/LINKS/email corner buttons
    // (hard corners, header font, turquoise outline), straddling the box's
    // top-left border so it slightly overlaps the window edge
    const backBtnW = width * 0.12 * boxScale * typeScale;
    const backBtnH = height * 0.07 * boxScale * typeScale;
    const backOverhang = width * 0.015 * boxScale * typeScale; // how far the button pokes past the border
    const backBtnX = boxX - backOverhang;
    const backBtnY = boxY - backOverhang;
    const backHovered = mouseX >= backBtnX && mouseX <= backBtnX + backBtnW &&
                        mouseY >= backBtnY && mouseY <= backBtnY + backBtnH;
    projectBackBtn = { x: backBtnX, y: backBtnY, w: backBtnW, h: backBtnH };

    g.strokeWeight(4);
    g.stroke(turquoise);
    g.rectMode(CORNER);
    if (backHovered) {
      g.fill(255, 224, 122); // lighter gold on hover
    } else {
      g.fill(gold);
    }
    g.rect(backBtnX, backBtnY, backBtnW, backBtnH);
    g.noStroke();
    g.fill(0);
    g.textFont(header);
    g.textAlign(CENTER, CENTER);
    g.textSize(width * 0.03 * boxScale * typeScale);
    g.textLeading(width * 0.03 * boxScale * typeScale);
    // no max-width here: with textAlign CENTER, p5 shifts x by +w/2 when a
    // width is given (unless rectMode is CENTER), which would push the label
    // off-center — so draw it exactly at the button's center instead
    g.text('back', backBtnX + backBtnW / 2, backBtnY + backBtnH / 2);

    // project name layout — centered in the box (drawn line-by-line after the
    // text scrims are painted so the scrim can hug the actual title width)
    // Title type scale: like typeScale but with a lower floor (600px instead of
    // 1000px), so titles scale down on mobile/small viewports instead of being
    // held at the 1000px size. At >= 600px it's 1, so mid/large screens are
    // unchanged; the description text keeps the original typeScale floor.
    const titleScale = Math.max(width, 600) / width;
    const titleSize = width * 0.036 * boxScale * titleScale;
    const titleLineH = width * 0.042 * boxScale * titleScale;
    g.textFont(header);
    g.textSize(titleSize);
    g.textLeading(titleLineH);
    const titleY = backBtnY + backBtnH + width * 0.02 * boxScale * titleScale;
    // Header font has no typographic apostrophes; use ASCII so "It’s lit"
    // doesn't draw a missing-glyph box.
    const titleText = String(proj.name || '').replace(/[‘’]/g, "'");
    const titleLines = wrapLines(titleText, boxW - margin * 2);

    // subtitle (second line of each project entry) sits just below the title
    const subtitleText = (proj.subtitle || '').trim();
    const subtitleSize = width * 0.017 * boxScale * typeScale;
    const subtitleLineH = subtitleSize * 1.35;
    g.textFont(descFont);
    g.textSize(subtitleSize);
    g.textLeading(subtitleLineH);
    const subtitleLayout = subtitleText
      ? layoutLinkSegments(tokenizeInlineLinks(subtitleText), boxW - margin * 2)
      : [];
    const subtitleGap = subtitleLayout.length ? width * 0.006 * boxScale * typeScale : 0;
    const subtitleY = titleY + titleLines.length * titleLineH + subtitleGap;
    const titleBlockBottom = subtitleY + subtitleLayout.length * subtitleLineH;

    // description area (uses bigger descMargin)
    g.textFont(descFont);
    g.textSize(width * DESC_TEXT_RATIO * boxScale * typeScale);
    g.textLeading(width * DESC_LINE_RATIO * boxScale * typeScale);
    const descX = boxX + descMargin;
    const descW = boxW - descMargin * 2;

    // video/link projects get a prominent button centered under the
    // title/subtitle and above the body text
    const isSoundcloud = isSoundcloudUrl(proj.video);
    const isExternalLink = isGithubUrl(proj.video) || isSoundcloud;
    const videoLabel = isSoundcloud
      ? 'listen on soundcloud'
      : isExternalLink ? 'View on Github' : 'play video';
    const videoLabelSize = width * 0.021 * boxScale * typeScale;
    const videoBtnH = videoLabelSize * 2.0;
    const videoGapY = width * 0.014 * boxScale * titleScale;
    const videoBtnY = titleBlockBottom + videoGapY;
    let videoBtnW = 0;
    let videoIconD = 0;
    let videoGap = 0;
    let videoPadX = 0;
    if (proj.video) {
      g.textFont(header);
      g.textSize(videoLabelSize);
      const videoLabelW = g.textWidth(videoLabel);
      if (isExternalLink) {
        videoPadX = videoLabelSize * 0.9;
        videoBtnW = videoPadX * 2 + videoLabelW;
      } else {
        videoIconD = videoLabelSize * 0.9;
        videoGap = videoLabelSize * 0.55;
        videoPadX = videoLabelSize * 0.8;
        videoBtnW = videoPadX * 2 + videoIconD + videoGap + videoLabelW;
      }
    }
    // description starts below the title/subtitle (and play button if any)
    const descTopY = proj.video
      ? videoBtnY + videoBtnH + videoGapY
      : titleBlockBottom + width * 0.03 * boxScale * titleScale;
    const descBottomY = boxY + boxH - margin;
    const descH = descBottomY - descTopY;

    const videoBtnX = boxX + (boxW - videoBtnW) / 2;

    // restore description font metrics used for the measurement pass
    g.textFont(descFont);
    g.textSize(width * DESC_TEXT_RATIO * boxScale * typeScale);
    g.textLeading(width * DESC_LINE_RATIO * boxScale * typeScale);

    // estimate total text height for scroll bounds
    g.textFont(descFont);
    const lineH = width * DESC_LINE_RATIO * boxScale * typeScale;
    const paraGap = lineH * 0.6;
    const markerRe = /^\[(image|videothumb):([\d,]+)\]$/;  // "[image:0,1]" or "[videothumb:0]"
    const splitRe = /(\[(?:image|videothumb):[\d,]+\])/;
    const sentenceRe = /(?<=\.)\s+(?=[A-Z0-9])/; // split after period + space + capital/digit

    // Word-wrap `str` into lines that fit inside maxW (using the overlay's
    // current font/size). Handles \n hard breaks inside the text.
    function wrapLines(str, maxW) {
      const out = [];
      if (!str.trim()) return out;
      for (const ln of str.split('\n')) {
        if (!ln.trim()) continue;
        const words = ln.split(' ');
        let line = words[0];
        let lineW = g.textWidth(line + ' ');
        for (let i = 1; i < words.length; i++) {
          const wordW = g.textWidth(words[i] + ' ');
          if (lineW + wordW > maxW && lineW > 0) {
            out.push(line);
            line = words[i];
            lineW = wordW;
          } else {
            line += ' ' + words[i];
            lineW += wordW;
          }
        }
        out.push(line);
      }
      return out;
    }

    // Tokenize inline links "[label](url)" into segments. Plain text has
    // url === null; link segments carry the target URL.
    function tokenizeInlineLinks(str) {
      const segs = [];
      const re = /\[([^\]]+)\]\(([^)\s]+)\)/g;
      let last = 0;
      let m;
      while ((m = re.exec(str)) !== null) {
        if (m.index > last) segs.push({ text: str.slice(last, m.index), url: null });
        segs.push({ text: m[1], url: m[2] });
        last = m.index + m[0].length;
      }
      if (last < str.length) segs.push({ text: str.slice(last), url: null });
      return segs;
    }

    // Word-wrap a tokenized segment list into visual lines, treating each
    // link as an atomic unit (a link never gets split across lines). Each
    // line is an array of { text, url, w, x } where x is the left offset
    // within the line. Measured with the overlay's current font/size.
    function layoutLinkSegments(segs, maxW) {
      const lines = [];
      let line = [];
      let lineW = 0;
      function flush() {
        if (!line.length) return;
        // strip any leading space from the first atom when it starts a line
        const first = line[0];
        const m = first.text.match(/^\s+/);
        if (m && first.url === null) {
          const lead = m[0];
          first.text = first.text.slice(lead.length);
          first.w = g.textWidth(first.text);
        }
        let x = 0;
        for (const s of line) { s.x = x; x += s.w; }
        lines.push(line);
        line = [];
        lineW = 0;
      }
      for (const seg of segs) {
        if (seg.url) {
          const w = g.textWidth(seg.text);
          if (lineW + w > maxW && lineW > 0) flush();
          line.push({ text: seg.text, url: seg.url, w });
          lineW += w;
        } else {
          // preserve the leading space of the segment (gap after a link) and a
          // trailing space after each word, so drawn words keep their spacing.
          // Single newlines inside a description paragraph are hard line breaks.
          const chunks = seg.text.split('\n');
          for (let ci = 0; ci < chunks.length; ci++) {
            if (ci > 0) flush();
            const m = chunks[ci].match(/^(\s*)([\s\S]*)$/);
            const lead = m[1] || '';
            const rest = m[2] || '';
            const words = rest.split(' ');
            // segment is only whitespace (e.g. space between two links)
            if (rest.trim() === '') {
              if (lead) {
                const w = g.textWidth(' ');
                if (lineW + w > maxW && lineW > 0) flush();
                line.push({ text: ' ', url: null, w });
                lineW += w;
              }
              continue;
            }
            let first = true;
            for (const word of words) {
              if (word === '') continue;
              const text = (first && lead) ? (lead + word + ' ') : (word + ' ');
              first = false;
              const w = g.textWidth(text);
              if (lineW + w > maxW && lineW > 0) flush();
              line.push({ text, url: null, w });
              lineW += w;
            }
          }
        }
      }
      flush();
      return lines;
    }

    // parse paragraphs from description (split on blank lines)
    const paragraphs = proj.description.split('\n\n').filter(s => s.trim());

    // ── measurement pass ──────────────────────────────────────
    let totalTextH = 0;

    for (let para of paragraphs) {
      const parts = para.split(splitRe);
      for (let part of parts) {
        if (!part || !part.trim()) continue;
        if (part.match(markerRe)) continue; // markers live in the collage now
        // text — split into sentences so each starts on its own line
        const sentences = part.split(sentenceRe);
        for (let i = 0; i < sentences.length; i++) {
          const s = sentences[i].trim();
          if (!s) continue;
          totalTextH += layoutLinkSegments(tokenizeInlineLinks(s), descW).length * lineH;
          totalTextH += paraGap; // double break after every period
        }
      }
    }
    const scrollMax = Math.max(0, totalTextH - descH);
    projectScrollMax = scrollMax;
    projectScrollPage = Math.max(lineH * 3, descH * 0.8);
    projectScrollY = constrain(projectScrollY, 0, scrollMax);

    // ── text scrims + title (scrims sit only under the text, not the whole
    // collage) ────────────────────────────────────────────────
    const titlePadX = width * 0.025 * boxScale * titleScale;
    const titlePadY = width * 0.014 * boxScale * titleScale;
    let titleWidest = 0;
    g.textFont(header);
    g.textSize(titleSize);
    for (const ln of titleLines) titleWidest = Math.max(titleWidest, g.textWidth(ln));
    if (subtitleLayout.length) {
      g.textFont(descFont);
      g.textSize(subtitleSize);
      for (const line of subtitleLayout) {
        let lineW = 0;
        for (const seg of line) lineW += seg.w;
        titleWidest = Math.max(titleWidest, lineW);
      }
    }
    g.noStroke();
    g.fill(0, 0, 0, 180);
    g.rect(
      boxX + boxW / 2 - titleWidest / 2 - titlePadX,
      titleY - titlePadY,
      titleWidest + titlePadX * 2,
      (titleBlockBottom - titleY) + titlePadY + (proj.video ? 0 : titlePadY)
    );

    // title text
    g.fill(gold);
    g.noStroke();
    g.textFont(header);
    g.textSize(titleSize);
    g.textLeading(titleLineH);
    g.textAlign(CENTER, TOP);
    for (let i = 0; i < titleLines.length; i++) {
      g.text(titleLines[i], boxX + boxW / 2, titleY + i * titleLineH);
    }

    // subtitle text (supports inline [label](url) links, centered per line)
    if (subtitleLayout.length) {
      g.noStroke();
      g.textFont(descFont);
      g.textSize(subtitleSize);
      g.textLeading(subtitleLineH);
      g.textAlign(LEFT, TOP);
      for (let i = 0; i < subtitleLayout.length; i++) {
        const line = subtitleLayout[i];
        let lineW = 0;
        for (const seg of line) lineW += seg.w;
        const startX = boxX + boxW / 2 - lineW / 2;
        const y = subtitleY + i * subtitleLineH;
        for (const seg of line) {
          const x = startX + seg.x;
          if (seg.url) {
            g.fill(gold);
            g.text(seg.text, x, y);
            g.stroke(gold);
            g.strokeWeight(1);
            const ascent = descFont._textAscent(subtitleSize);
            g.line(x, y + ascent + 2, x + seg.w, y + ascent + 2);
            g.noStroke();
            projectLinkRects.push({
              x, y, w: seg.w, h: subtitleLineH,
              url: seg.url, label: seg.text,
            });
          } else {
            g.fill(turquoise);
            g.text(seg.text, x, y);
          }
        }
      }
    }

    // video/link button — prominent, centered below the title/subtitle and
    // above the body text. Registered as a hit bound.
    if (proj.video) {
      const videoHovered = mouseX >= videoBtnX && mouseX <= videoBtnX + videoBtnW &&
                           mouseY >= videoBtnY && mouseY <= videoBtnY + videoBtnH;
      imageBounds.push({
        x: videoBtnX, y: videoBtnY, w: videoBtnW, h: videoBtnH,
        type: isExternalLink ? 'external-link' : 'videothumb',
      });
      g.noStroke();
      g.strokeWeight(4);
      g.stroke(turquoise);
      g.fill(videoHovered ? color(255, 224, 122) : gold);
      g.rect(videoBtnX, videoBtnY, videoBtnW, videoBtnH);
      const iconCy = videoBtnY + videoBtnH / 2;
      g.noStroke(); // label/icon should be fill-only (no turquoise outline)
      if (videoIconD > 0) {
        const iconCx = videoBtnX + videoPadX + videoIconD / 2;
        const triS = videoIconD * 0.5;
        g.fill(0);
        g.triangle(
          iconCx - triS * 0.35, iconCy - triS * 0.55,
          iconCx - triS * 0.35, iconCy + triS * 0.55,
          iconCx + triS * 0.65, iconCy
        );
      }
      g.fill(0);
      g.textFont(header);
      g.textSize(videoLabelSize);
      g.textLeading(videoLabelSize);
      g.textAlign(LEFT, CENTER);
      g.text(videoLabel, videoBtnX + videoPadX + videoIconD + videoGap, iconCy);
    }

    // ── render pass ──────────────────────────────────────────
    g.push();
    g.drawingContext.save();
    g.drawingContext.beginPath();
    g.drawingContext.rect(descX, descTopY, descW, descH);
    g.drawingContext.clip();

    let drawY = descTopY - projectScrollY;
    let contentY = 0; // unscrolled content offset (for selectable DOM text layer)
    let textHTML = '';
    const escHTML = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    g.textFont(descFont);
    const descTextSize = width * DESC_TEXT_RATIO * boxScale * typeScale;
    g.textSize(descTextSize);
    g.textLeading(lineH);
    g.textAlign(LEFT, TOP); // description text is left-aligned

    for (let para of paragraphs) {
      const parts = para.split(splitRe);
      for (let part of parts) {
        if (!part || !part.trim()) continue;
        if (part.match(markerRe)) continue; // markers live in the collage now
        // text — split into sentences, each on its own line. Inline links
        // ([label](url)) are drawn in gold + underlined, and their screen
        // rects are recorded so DOM anchors (createA) can overlay them.
        g.textFont(descFont);
        g.textSize(descTextSize);
        g.textLeading(lineH);
        g.textAlign(LEFT, TOP);
        const sentences = part.split(sentenceRe);

        // Lay out all sentences in this text block first so a single dark
        // scrim can hug the actual text width/height. Short blocks (e.g.
        // "It’s lit" credits) are centered as a group in the description area.
        const block = [];
        let blockW = 0;
        let blockH = 0;
        for (let i = 0; i < sentences.length; i++) {
          const sentence = sentences[i].trim();
          if (!sentence) continue;
          const lines = layoutLinkSegments(tokenizeInlineLinks(sentence), descW);
          let sentenceW = 0;
          for (const line of lines) {
            for (const seg of line) sentenceW = Math.max(sentenceW, seg.x + seg.w);
          }
          blockW = Math.max(blockW, sentenceW);
          blockH += lines.length * lineH;
          block.push({ lines, lineCount: lines.length });
        }
        const blockContentW = Math.min(blockW, descW);
        const blockOffsetX = Math.max(0, (descW - blockContentW) / 2);
        if (block.length > 0) {
          const scrimPadX = width * 0.012 * boxScale * typeScale;
          g.noStroke();
          g.fill(0, 0, 0, 165);
          // no vertical scrim padding — keeps the gap/padding around the
          // play button and between paragraphs free of the scrim
          g.rect(
            descX + blockOffsetX - scrimPadX,
            drawY,
            blockContentW + scrimPadX * 2,
            blockH + (block.length - 1) * paraGap
          );
        }

        for (const item of block) {
          for (const line of item.lines) {
            for (const seg of line) {
              const x = descX + blockOffsetX + seg.x;
              const styleBase = `position:absolute;left:${blockOffsetX + seg.x}px;top:${contentY}px;font-size:${descTextSize}px;line-height:${lineH}px;font-family:'Space Grotesk',sans-serif;white-space:pre;color:rgba(0,0,0,0);pointer-events:auto;`;
              if (seg.url) {
                // gold + underline on the canvas
                g.fill(gold);
                g.text(seg.text, x, drawY);
                g.stroke(gold);
                g.strokeWeight(1);
                // NOTE: pass the text size explicitly. p5's textAscent()
                // falls back to the font's parent renderer (the main WEBGL
                // canvas) when given no argument, so g.textAscent() would
                // return an ascent based on the wrong text size.
                const ascent = descFont._textAscent(descTextSize);
                const baseline = drawY + ascent;
                g.line(x, baseline + 2, x + seg.w, baseline + 2);
                g.noStroke();
                g.fill(255);
                // only overlay a clickable anchor when the link's line is
                // fully inside the visible description area
                if (drawY >= descTopY && drawY + lineH <= descTopY + descH) {
                  projectLinkRects.push({ x, y: drawY, w: seg.w, h: lineH, url: seg.url, label: seg.text });
                }
                // selectable/copyable link in DOM text layer
                textHTML += `<a href="${escHTML(seg.url)}" target="_blank" rel="noopener" style="${styleBase}text-decoration:none;">${escHTML(seg.text)}</a>`;
              } else {
                g.fill(255); // white body text over the dark scrim
                g.text(seg.text, x, drawY);
                // selectable/copyable text in DOM text layer
                if (seg.text.trim()) {
                  textHTML += `<span style="${styleBase}">${escHTML(seg.text)}</span>`;
                }
              }
            }
            drawY += lineH;
            contentY += lineH;
          }
          drawY += paraGap; // double break after every period
          contentY += paraGap;
        }
      }
    }

    g.drawingContext.restore();
    g.pop();

    // scroll indicators (gold triangles overlapping the text scrim's right edge)
    const indicatorSize = width * 0.007 * boxScale * typeScale;
    const indicatorRight = descX + descW - indicatorSize * 2.2;
    const indicatorCenterY = (descTopY + descBottomY) / 2;
    const indicatorHitHalf = Math.max(indicatorSize * 1.7, 16);
    const indicatorUpCy = indicatorCenterY - indicatorSize * 1.75;
    const indicatorDownCy = indicatorCenterY + indicatorSize * 1.75;

    if (projectScrollY > 0) {
      const upHovered = mouseX >= indicatorRight - indicatorHitHalf &&
                        mouseX <= indicatorRight + indicatorHitHalf &&
                        mouseY >= indicatorUpCy - indicatorHitHalf &&
                        mouseY <= indicatorUpCy + indicatorHitHalf;
      imageBounds.push({
        x: indicatorRight - indicatorHitHalf, y: indicatorUpCy - indicatorHitHalf,
        w: indicatorHitHalf * 2, h: indicatorHitHalf * 2, type: 'scroll-up',
      });
      g.fill(upHovered ? color(255, 224, 122) : gold);
      g.noStroke();
      g.triangle(
        indicatorRight, indicatorCenterY - indicatorSize * 2.5,
        indicatorRight - indicatorSize * 1.5, indicatorCenterY - indicatorSize * 1,
        indicatorRight + indicatorSize * 1.5, indicatorCenterY - indicatorSize * 1
      );
    }
    if (projectScrollY < scrollMax) {
      const downHovered = mouseX >= indicatorRight - indicatorHitHalf &&
                          mouseX <= indicatorRight + indicatorHitHalf &&
                          mouseY >= indicatorDownCy - indicatorHitHalf &&
                          mouseY <= indicatorDownCy + indicatorHitHalf;
      imageBounds.push({
        x: indicatorRight - indicatorHitHalf, y: indicatorDownCy - indicatorHitHalf,
        w: indicatorHitHalf * 2, h: indicatorHitHalf * 2, type: 'scroll-down',
      });
      g.fill(downHovered ? color(255, 224, 122) : gold);
      g.noStroke();
      g.triangle(
        indicatorRight, indicatorCenterY + indicatorSize * 2.5,
        indicatorRight - indicatorSize * 1.5, indicatorCenterY + indicatorSize * 1,
        indicatorRight + indicatorSize * 1.5, indicatorCenterY + indicatorSize * 1
      );
    }

    // render the overlay as a textured plane in WEBGL, centered on screen
    drawOverlayPlane(g);

    // sync selectable/copyable DOM text layer over the description area
    syncProjectTextLayer({
      x: descX, y: descTopY, w: descW, h: descH,
      totalH: totalTextH,
      scrollY: projectScrollY,
      html: textHTML,
    });

    // position DOM <a> anchors over this frame's visible inline links
    syncProjectLinks(projectLinkRects);
  } else {
    syncProjectLinks([]); // hide any leftover inline-link anchors
    hideProjectTextLayer();
  }

  // ── bio box (styled like the project modal) ─────────────────
  if (bioMode && bioData) {
    const boxW = width * 0.9;
    const boxH = height * 0.9;
    const boxX = (width - boxW) / 2;
    const boxY = (height - boxH) / 2;
    const boxScale = boxW / (width * 0.8);
    const typeScale = Math.max(width, 1000) / width;
    const margin = width * 0.04 * boxScale;
    const descMargin = width * 0.07 * boxScale;

    const g = bioOverlay;
    g.clear();

    // dimmed backdrop
    g.noStroke();
    g.fill(0);
    g.rect(0, 0, width, height);
    g.fill(tTurquoise);
    g.rect(0, 0, width, height);

    // bio image as full-bleed cover background, clipped inside the modal box
    g.push();
    g.drawingContext.save();
    g.drawingContext.beginPath();
    g.drawingContext.rect(boxX, boxY, boxW, boxH);
    g.drawingContext.clip();
    g.noStroke();
    g.fill(15, 50, 48);
    g.rect(boxX, boxY, boxW, boxH);
    if (bioImage && bioImage.width > 0) {
      const imgAspect = bioImage.width / bioImage.height;
      const boxAspect = boxW / boxH;
      let sx = 0, sy = 0, sw = bioImage.width, sh = bioImage.height;
      if (imgAspect > boxAspect) {
        sw = bioImage.height * boxAspect;
        sx = (bioImage.width - sw) / 2;
      } else {
        sh = bioImage.width / boxAspect;
        sy = (bioImage.height - sh) / 2;
      }
      g.image(bioImage, boxX, boxY, boxW, boxH, sx, sy, sw, sh);
    }
    g.drawingContext.restore();
    g.pop();

    // centered border
    g.strokeWeight(4);
    g.stroke(magenta);
    g.noFill();
    g.rect(boxX, boxY, boxW, boxH);

    // gold back button top-left (matches project modal)
    const backBtnW = width * 0.12 * boxScale * typeScale;
    const backBtnH = height * 0.07 * boxScale * typeScale;
    const backOverhang = width * 0.015 * boxScale * typeScale;
    const backBtnX = boxX - backOverhang;
    const backBtnY = boxY - backOverhang;
    const backHovered = mouseX >= backBtnX && mouseX <= backBtnX + backBtnW &&
                        mouseY >= backBtnY && mouseY <= backBtnY + backBtnH;
    bioBackBtn = { x: backBtnX, y: backBtnY, w: backBtnW, h: backBtnH };
    g.strokeWeight(4);
    g.stroke(turquoise);
    g.rectMode(CORNER);
    g.fill(backHovered ? color(255, 224, 122) : gold);
    g.rect(backBtnX, backBtnY, backBtnW, backBtnH);
    g.noStroke();
    g.fill(0);
    g.textFont(header);
    g.textAlign(CENTER, CENTER);
    g.textSize(width * 0.03 * boxScale * typeScale);
    g.textLeading(width * 0.03 * boxScale * typeScale);
    g.text('back', backBtnX + backBtnW / 2, backBtnY + backBtnH / 2);

    // centered gold "About" title with dark scrim (matches project title)
    const titleScale = Math.max(width, 600) / width;
    const titleSize = width * 0.036 * boxScale * titleScale;
    const titleLineH = width * 0.042 * boxScale * titleScale;
    const titleY = backBtnY + backBtnH + width * 0.02 * boxScale * titleScale;
    const titleText = 'About';
    g.textFont(header);
    g.textSize(titleSize);
    g.textLeading(titleLineH);
    const titleW = g.textWidth(titleText);
    const titlePadX = width * 0.025 * boxScale * titleScale;
    const titlePadY = width * 0.014 * boxScale * titleScale;
    g.noStroke();
    g.fill(0, 0, 0, 180);
    g.rect(
      boxX + boxW / 2 - titleW / 2 - titlePadX,
      titleY - titlePadY,
      titleW + titlePadX * 2,
      titleLineH + titlePadY * 2
    );
    g.fill(gold);
    g.textAlign(CENTER, TOP);
    g.text(titleText, boxX + boxW / 2, titleY);

    // content area
    const contentX = boxX + descMargin;
    const contentW = boxW - descMargin * 2;
    const contentTopY = titleY + titleLineH + width * 0.03 * boxScale * titleScale;
    const contentBottomY = boxY + boxH - margin;
    const contentH = contentBottomY - contentTopY;
    const descTextSize = width * DESC_TEXT_RATIO * boxScale * typeScale;
    const lineH = width * DESC_LINE_RATIO * boxScale * typeScale;
    const paraGap = lineH * 0.6;
    const sentenceRe = /(?<=\.)\s+(?=[A-Z0-9])/;

    g.textFont(descFont);
    g.textSize(descTextSize);
    g.textLeading(lineH);

    function wrapBioLines(str, maxW) {
      const out = [];
      if (!str.trim()) return out;
      for (const ln of str.split('\n')) {
        if (!ln.trim()) continue;
        const words = ln.split(' ');
        let line = words[0];
        let lineW = g.textWidth(line + ' ');
        for (let i = 1; i < words.length; i++) {
          const wordW = g.textWidth(words[i] + ' ');
          if (lineW + wordW > maxW && lineW > 0) {
            out.push(line);
            line = words[i];
            lineW = wordW;
          } else {
            line += ' ' + words[i];
            lineW += wordW;
          }
        }
        out.push(line);
      }
      return out;
    }

    const body = bioData.body || '';
    const sentences = body.split(sentenceRe).map(s => s.trim()).filter(s => s);

    // measurement pass
    let totalH = 0;
    for (const s of sentences) {
      totalH += wrapBioLines(s, contentW).length * lineH + paraGap;
    }
    bioScrollMax = Math.max(0, totalH - contentH);
    bioScrollPage = Math.max(lineH * 3, contentH * 0.8);
    bioScrollY = constrain(bioScrollY, 0, bioScrollMax);

    // render pass (scrollable text, clipped to content area)
    g.push();
    g.drawingContext.save();
    g.drawingContext.beginPath();
    g.drawingContext.rect(contentX, contentTopY, contentW, contentH);
    g.drawingContext.clip();

    let drawY = contentTopY - bioScrollY;
    g.textFont(descFont);
    g.textSize(descTextSize);
    g.textLeading(lineH);
    g.textAlign(LEFT, TOP);
    const scrimPadX = width * 0.012 * boxScale * typeScale;

    for (const sentence of sentences) {
      const lines = wrapBioLines(sentence, contentW);
      if (!lines.length) continue;
      let blockW = 0;
      for (const ln of lines) blockW = Math.max(blockW, g.textWidth(ln));
      const blockContentW = Math.min(blockW, contentW);
      const blockOffsetX = Math.max(0, (contentW - blockContentW) / 2);
      const blockH = lines.length * lineH;
      g.noStroke();
      g.fill(0, 0, 0, 165);
      g.rect(
        contentX + blockOffsetX - scrimPadX,
        drawY,
        blockContentW + scrimPadX * 2,
        blockH
      );
      g.fill(255);
      for (let i = 0; i < lines.length; i++) {
        g.text(lines[i], contentX + blockOffsetX, drawY + i * lineH);
      }
      drawY += blockH + paraGap;
    }

    g.drawingContext.restore();
    g.pop();

    // scroll indicators (match project modal: small gold triangles, clickable)
    const indicatorSize = width * 0.007 * boxScale * typeScale;
    const indicatorRight = contentX + contentW - indicatorSize * 2.2;
    const indicatorCenterY = (contentTopY + contentBottomY) / 2;
    const indicatorHitHalf = Math.max(indicatorSize * 1.7, 16);
    const indicatorUpCy = indicatorCenterY - indicatorSize * 1.75;
    const indicatorDownCy = indicatorCenterY + indicatorSize * 1.75;
    bioScrollBounds = [];

    if (bioScrollY > 0) {
      const upHovered = mouseX >= indicatorRight - indicatorHitHalf &&
                        mouseX <= indicatorRight + indicatorHitHalf &&
                        mouseY >= indicatorUpCy - indicatorHitHalf &&
                        mouseY <= indicatorUpCy + indicatorHitHalf;
      bioScrollBounds.push({
        x: indicatorRight - indicatorHitHalf, y: indicatorUpCy - indicatorHitHalf,
        w: indicatorHitHalf * 2, h: indicatorHitHalf * 2, type: 'scroll-up',
      });
      g.fill(upHovered ? color(255, 224, 122) : gold);
      g.noStroke();
      g.triangle(
        indicatorRight, indicatorCenterY - indicatorSize * 2.5,
        indicatorRight - indicatorSize * 1.5, indicatorCenterY - indicatorSize * 1,
        indicatorRight + indicatorSize * 1.5, indicatorCenterY - indicatorSize * 1
      );
    }
    if (bioScrollY < bioScrollMax) {
      const downHovered = mouseX >= indicatorRight - indicatorHitHalf &&
                          mouseX <= indicatorRight + indicatorHitHalf &&
                          mouseY >= indicatorDownCy - indicatorHitHalf &&
                          mouseY <= indicatorDownCy + indicatorHitHalf;
      bioScrollBounds.push({
        x: indicatorRight - indicatorHitHalf, y: indicatorDownCy - indicatorHitHalf,
        w: indicatorHitHalf * 2, h: indicatorHitHalf * 2, type: 'scroll-down',
      });
      g.fill(downHovered ? color(255, 224, 122) : gold);
      g.noStroke();
      g.triangle(
        indicatorRight, indicatorCenterY + indicatorSize * 2.5,
        indicatorRight - indicatorSize * 1.5, indicatorCenterY + indicatorSize * 1,
        indicatorRight + indicatorSize * 1.5, indicatorCenterY + indicatorSize * 1
      );
    }

    // render as textured plane
    drawOverlayPlane(g);
  } else {
    bioBackBtn = null;
    bioScrollBounds = [];
  }

  // FX feature disabled for now (return to later)
  // // ── active shader: post-process the whole canvas as the final pass ──
  // // filter(SHADER) applies to everything already drawn this frame (particles,
  // // boxes, overlay planes) — the most p5-native way to filter "the whole page".
  // // IMPORTANT: p5's filter() only forwards a custom shader when it's the FIRST
  // // argument — `filter(shader)`. The `filter(SHADER, shader)` form drops the
  // // shader and falls into the built-in filter path instead.
  // if (activeShaderId && shaderCache[activeShaderId]) {
  //   const s = shaderCache[activeShaderId];
  //   try {
  //     s.setUniform('uTime', millis() / 1000.0);
  //   } catch (_) { /* uTime may not exist in user-edited shaders — ignore */ }
  //   filter(s);
  // }
  //
  // // keep the DOM shader panel's visibility in sync with shaderMode
  // if (shaderMode) {
  //   if (!shaderPanel || shaderPanel.elt.style.display === 'none') {
  //     if (shaderPanel) shaderPanel.style('display', 'flex');
  //   }
  // } else if (shaderPanel) {
  //   shaderPanel.hide();
  // }

}


// ── Browser back-button support ──────────────────────────────
// The app pushes a history entry each time it leaves its default state
// (particle field). When the browser back button is pressed, popstate resets
// the page to the default state; from the default state back truly leaves.

function isDefaultState() {
  return !galleryMode && !projectMode && !bioMode && !linksMode && !contactMode && !videoMode; // && !shaderMode; // FX disabled
}

function resetToDefaultState() {
  galleryMode = false;
  projectMode = false;
  bioMode = false;
  linksMode = false;
  contactMode = false;
  // shaderMode = false; // FX disabled
  selectedProjectId = -1;
  projectScrollY = 0;
  bioScrollY = 0;
  if (videoMode) hideVimeo();
  if (contactForm) contactForm.hide();
  changeCubesToImages(false); // revert to cubes
  returnCubesToParticles();   // move cubes back to particle positions
}

function mouseClicked() {
  // If a full-screen video is playing, clicking anywhere dismisses it
  if (videoMode) {
    hideVimeo();
    return;
  }

  // While a project modal is open it owns all clicks, so the larger modal
  // can't accidentally trigger the corner nav buttons underneath it.
  if (projectMode && selectedProjectId >= 0) {
    // clicking the gold "back" button in the box's upper-left corner closes it
    if (projectBackBtn &&
        mouseX >= projectBackBtn.x && mouseX <= projectBackBtn.x + projectBackBtn.w &&
        mouseY >= projectBackBtn.y && mouseY <= projectBackBtn.y + projectBackBtn.h) {
      projectMode = false;
      return;
    }
    const proj = projects[selectedProjectId];
    for (let b of imageBounds) {
      if (mouseX >= b.x && mouseX <= b.x + b.w &&
          mouseY >= b.y && mouseY <= b.y + b.h) {
        handleProjectHitBound(b, proj);
        return;
      }
    }
    // close project box only when clicking outside the box area (uses the
    // live projectBox rect from the render pass so it matches the drawn box)
    const b = projectBox;
    if (b) {
      const outside = mouseX < b.x || mouseX > b.x + b.w || mouseY < b.y || mouseY > b.y + b.h;
      if (outside) projectMode = false;
    }
    return;
  }

  // Bio modal owns its back button and clickable scroll arrows.
  if (bioMode) {
    if (bioBackBtn &&
        mouseX >= bioBackBtn.x && mouseX <= bioBackBtn.x + bioBackBtn.w &&
        mouseY >= bioBackBtn.y && mouseY <= bioBackBtn.y + bioBackBtn.h) {
      bioMode = false;
      return;
    }
    for (const b of bioScrollBounds) {
      if (mouseX >= b.x && mouseX <= b.x + b.w &&
          mouseY >= b.y && mouseY <= b.y + b.h) {
        scrollBioBy(b.type === 'scroll-up' ? -bioScrollPage : bioScrollPage);
        return;
      }
    }
  }

  if(wHovered && galleryMode && !bioMode && !linksMode){ //a way to get out of gallery mode
    galleryMode = false;
    projectMode = false;
    changeCubesToImages(false);
    returnCubesToParticles();
  }
  if(wHovered && !galleryMode && !bioMode && !linksMode){
    galleryMode = true;
    bioMode = false;
    linksMode = false;
    if (contactMode) { contactMode = false; contactForm.hide(); }
  }
  
  if(exitHovered && galleryMode){
    galleryMode = false;
    projectMode = false;
    changeCubesToImages(false);
    returnCubesToParticles();
    bioMode = false;
    linksMode = false;
    if (contactMode) { contactMode = false; contactForm.hide(); }
  }
  if(exitHovered && bioMode){
    bioMode = false;
  }
  if(exitHovered && linksMode){
    linksMode = false;
  }
  if(exitHovered && contactMode){
    contactMode = false;
    contactForm.hide();
  }

  if(biohovered && !linksMode){
    galleryMode = false;
    projectMode = false;
    changeCubesToImages(false); //revert to cubes
    returnCubesToParticles(); //move cubes back to particle positions
    if (contactMode) { contactMode = false; contactForm.hide(); }
    bioMode = true;
    bioScrollY = 0;
    return;
  }

  if(linkshovered && !bioMode){
    galleryMode = false;
    projectMode = false;
    bioMode = false;
    changeCubesToImages(false);
    returnCubesToParticles();
    if (contactMode) { contactMode = false; contactForm.hide(); }
    linksMode = true;
    return;
  }

  if(contacthovered && !bioMode && !linksMode){
    galleryMode = false;
    projectMode = false;
    bioMode = false;
    linksMode = false;
    changeCubesToImages(false);
    returnCubesToParticles();
    contactMode = true;
    contactForm.style('display', 'flex'); // show with flex (not block) so centering works
    return;
  }

  // FX feature disabled for now (return to later)
  // // bottom-center FX box opens the shader panel (any mode except overlays)
  // if (shaderHovered && !bioMode && !linksMode && !contactMode && !projectMode) {
  //   shaderMode = true;
  //   shaderPanel.style('display', 'flex'); // show panel (createShadersPanel starts hidden)
  //   refreshShaderPanel();
  //   return;
  // }

  // cube clicks are disabled while a project is open (handled above)
  if (galleryMode && !projectMode && hoveredProjectId >= 0) {
    if (selectedProjectId !== hoveredProjectId) {
      projectScrollY = 0; // reset scroll for new project
    }
    selectedProjectId = hoveredProjectId;
    projectMode = true;
  } else if (bioMode && !exitHovered) {
    // close bio box when clicking outside (keep in sync with the drawn box)
    const bw = width * 0.9;
    const bh = height * 0.9;
    const bx = (width - bw) / 2;
    const by = (height - bh) / 2;
    if (mouseX < bx || mouseX > bx + bw || mouseY < by || mouseY > by + bh) {
      bioMode = false;
    }
  }
}

function mouseWheel(event) {
  if (videoMode) return false;
  if (projectMode) {
    // Scroll the project text directly and mirror it into the selectable DOM
    // box. (Returning false makes p5 preventDefault, so we can't rely on the
    // browser's native scroll here — even when the wheel targets the DOM box.)
    projectScrollY += event.delta;
    if (projectTextBox) projectTextBox.elt.scrollTop = projectScrollY;
    return false; // prevent page scroll
  }
  if (bioMode) {
    bioScrollY += event.delta;
    return false;
  }
}

// Touch (mobile) scrolling for the scrollable overlays.
// Dragging up moves content up (scrolls forward), matching natural touch scroll.
function touchMoved() {
  if (videoMode) return false;
  if (projectMode) {
    projectScrollY += (pmouseY - mouseY);
    if (projectTextBox) projectTextBox.elt.scrollTop = projectScrollY;
    return false; // prevent the page from scrolling
  }
  if (bioMode) {
    bioScrollY += (pmouseY - mouseY);
    return false;
  }
}

function touchStarted() {
  // NOTE: intentionally return nothing (no preventDefault). p5 fires mouseClicked()
  // from the browser's native "click" event, and on mobile the browser only
  // synthesizes that click if touchstart was NOT preventDefault'd — so returning
  // false here broke tapping video thumbnails and the back button on phones.
  // Page scroll/zoom is already handled by p5's touch-action:none on the canvas
  // plus the touchMoved() handler below.
}

function keyPressed() {
  if (keyCode === ESCAPE && videoMode) {
    hideVimeo();
    return;
  }
  if (keyCode === ESCAPE && galleryMode) {
    if (projectMode) {
      projectMode = false;
    } else {
      galleryMode = false;
      changeCubesToImages(false);
      returnCubesToParticles();
    }
  }
  if (keyCode === ESCAPE && bioMode) {
    bioMode = false;
  }
  if (keyCode === ESCAPE && linksMode) {
    linksMode = false;
  }
  if (keyCode === ESCAPE && contactMode) {
    contactMode = false;
    contactForm.hide();
  }
}

class Particle{
  constructor(id){
    let loc = createVector(random(width), random(height));
    let vel = createVector(random(-1, 1), random(-1, 1));
    this.position = loc;
    this.velocity = vel;
    this.size = width/20;
    this.zOff = 0; // z offset for drawing; lerped between modes in update()
    let pColor = color(random(255), random(255), random(255));
    this.pColor = pColor;
    this.birthTime = millis();
    this.age;
    this.enforceMainRect = true; // toggle for whether to keep particles in main content box
    this.turquoise = turquoise;
    this.magenta = magenta;
    this.gold = gold;
    this.angle = random(TWO_PI);
    this.rotationSpeed = random(-0.01, 0.01);
    this.projectId = id; //each box is associated with a project
    this.image = projects[id].image;
  }
  show(){
    let c = lerpColor(this.turquoise, this.magenta, this.age / 5000);
    const img = projectImages[this.projectId];
    if(this.showImage && img && img.width > 0){
      fill(255); // avoid tinting the project thumbnail texture
      texture(img);
    } else {
      // ensure no stale texture leaks onto untextured cubes
      if (_renderer && _renderer._tex !== undefined) _renderer._tex = null;
      fill(c);
    }
    noStroke();
    push();
    // zOff is -size while bouncing (keeps the cube behind the z=20 corner
    // buttons) and 0 in gallery mode; lerped in update() for smooth transitions.
    translate(this.position.x - width / 2, this.position.y - height / 2, this.zOff);
    rotateX(this.angle);
    rotateY(this.angle);
    rotateZ(this.angle);
    box(this.size);
    pop();
  }
  update(){
    this.age = millis() - this.birthTime;
    this.angle += this.rotationSpeed;
    this.position.add(this.velocity);
    // apply subtle swirling wind force
    this.velocity.add( getWindAt(this.position) );
    // keep speeds reasonable (raised from 3 so mouse bounces can actually fly)
    this.velocity.limit(6);

    if(this.enforceMainRect){
      enforceMainRect(this);
    }

    // z offset: bouncing mode pushes the cube back by one size so it stays
    // behind the corner buttons; gallery mode sits at 0 (grid flush, like
    // before). Lerp so the fly-in/out to the grid stays smooth.
    this.zOff = lerp(this.zOff, this.showImage ? 0 : -this.size, 0.1);

    // bounce off the canvas walls when the cube's EDGE touches (not the center)
    const half = this.size / 2;
    if (this.position.x > width - half || this.position.x < half) {
      this.position.x = constrain(this.position.x, half, width - half);
      this.velocity.x *= -1;
      this.birthTime = millis(); //reborn when it hits the wall
    }
    if (this.position.y > height - half || this.position.y < half) {
      this.position.y = constrain(this.position.y, half, height - half);
      this.velocity.y *= -1;
      this.birthTime = millis(); //reborn when it hits the wall
    }
  }
 
}

class MenuItem{ //figure out positioning
  constructor(itemname, itemnumber){
    this.x = width * 0.17;
    this.y = height * 0.17;
    this.w = width * 0.15;
    this.h = height * 0.15;
    this.hovered = false;
    this.name = itemname;
    this.number = itemnumber;
  }
  show(){
    push();
    translate(-width/2 + this.x, -height/2 + this.y, 20);
    strokeWeight(4);
    stroke(turquoise);
    rectMode(CENTER);
    if (this.hovered) {
      fill(gold);
    } else {
      noFill();
    }
    rect(0, 0, this.w, this.h);

    // label
    fill(0);
    noStroke();
    textAlign(CENTER, CENTER);
    textSize(width * 0.06);
    textLeading(width * 0.06);
    text(this.name, 0, 0, this.w);
    pop();  
  }
}


//helpers

// collision resolver (equal-mass elastic, circle-approximation + separation)
function  resolveCollision(a, b) {
    // Collision happens when the cubes' EDGES touch: centers closer than
    // half(a) + half(b). (Old code used a fixed radius of 10, so larger cubes
    // passed through each other before bouncing.)
    const minDist = (a.size + b.size) / 2;
    let n = p5.Vector.sub(b.position, a.position);
    let d = n.mag();
    if (d === 0) {
    // jitter to avoid divide-by-zero
      n = createVector(random(-1,1), random(-1,1));
      d = n.mag();
    }
    if (d < minDist) {
      n.normalize();
      // separate overlapping boxes
      const overlap = (minDist - d);
      a.position.add(p5.Vector.mult(n, -overlap * 0.5));
      b.position.add(p5.Vector.mult(n, overlap * 0.5));

      // decompose velocities into normal/tangent
      const aNormProj = p5.Vector.dot(a.velocity, n);
      const bNormProj = p5.Vector.dot(b.velocity, n);
      const aNorm = p5.Vector.mult(n, aNormProj);
      const bNorm = p5.Vector.mult(n, bNormProj);
      const aTang = p5.Vector.sub(a.velocity, aNorm);
      const bTang = p5.Vector.sub(b.velocity, bNorm);

      // swap normal components (elastic equal-mass collision)
      a.velocity = p5.Vector.add(aTang, bNorm);
      b.velocity = p5.Vector.add(bTang, aNorm);

      a.birthTime = millis();
      b.birthTime = millis();
  }
}

// Mouse collision: treat the cursor as an immovable cube so floating cubes
// bounce off a hitbox around the mouse. Unlike cube-cube collisions (which
// swap equal masses), the hitbox is fixed, so the cube's normal velocity is
// reflected like a ball off a wall, while the tangential component survives.
// Only active in the floating/bouncing mode (not gallery or any overlay).
function handleMouseHitbox() {
  // skip when the cursor is off-canvas or the scene isn't in floating mode
  if (mouseX < 0 || mouseX > width || mouseY < 0 || mouseY > height) return;
  if (galleryMode || projectMode || bioMode || linksMode || contactMode || videoMode || shaderMode) return;

  // (re)anchor the virtual particle to the cursor each frame
  if (!mouseHitbox.position) {
    mouseHitbox.position = createVector(mouseX, mouseY);
    mouseHitbox.velocity = createVector(0, 0);
  } else {
    mouseHitbox.position.set(mouseX, mouseY);
    mouseHitbox.velocity.set(0, 0);
  }
  // hitbox diameter: a bit larger than a cube so it's easy to catch/throw them
  mouseHitbox.size = width / 10;

  for (let p of particles) {
    resolveMouseCollision(p);
  }
}

// Single-body bounce off the fixed cursor hitbox (circle approximation).
function resolveMouseCollision(p) {
  const minDist = (p.size + mouseHitbox.size) / 2;
  let n = p5.Vector.sub(p.position, mouseHitbox.position);
  let d = n.mag();
  if (d === 0) {
    // jitter to avoid divide-by-zero
    n = createVector(random(-1, 1), random(-1, 1));
    d = n.mag();
  }
  if (d < minDist) {
    n.normalize();
    // push the cube fully out of the hitbox (the cursor never moves)
    const overlap = minDist - d;
    p.position.add(p5.Vector.mult(n, overlap));

    // reflect the normal component of the cube's velocity off the fixed hitbox
    // and AMPLIFY it (MOUSE_BOUNCE > 1) so cubes launch off the cursor faster
    // than they arrived — a super-elastic "whack".
    const vNorm = p5.Vector.dot(p.velocity, n);
    if (vNorm < 0) { // only reflect when moving INTO the hitbox
      const normal = p5.Vector.mult(n, vNorm * MOUSE_BOUNCE);
      const tangent = p5.Vector.sub(p.velocity, p5.Vector.mult(n, vNorm));
      p.velocity = p5.Vector.sub(tangent, normal);
    }

    p.birthTime = millis();
  }
}

function getWindAt(position) {
  // perfect circular swirl around canvas center
  const center = createVector(width / 2, height / 2);
  let r = p5.Vector.sub(position, center);
  const dist = r.mag();
  if (dist === 0) return createVector(0, 0);

  // tangent (perpendicular) gives circular flow
  let tangent = createVector(-r.y, r.x).normalize();

  // slow precession of the whole field
  const spin = millis() * 0.0002; // tweak to speed up/down
  tangent.rotate(spin);

  // fade wind toward edges
  const maxR = min(width, height) * 0.5;
  const falloff = constrain(1 - dist / maxR, 0, 1);

  return tangent.mult(WIND_STRENGTH * falloff);
}

function enforceMainRect(p) {
  // use the same live box dims as the drawn rect (height hugs the blurb text)
  const rectHalfW = mainBox.w * 0.5;
  const rectHalfH = mainBox.h * 0.5;
  const half = p.size / 2; // half of the cube's edge (not a hardcoded 5)
  // local position relative to rect center
  const localX = p.position.x - width / 2;
  const localY = p.position.y - height / 2;

  // The cube's EDGE must stay clear of the rectangle, so the CENTER must stay
  // outside the rectangle inflated by half the cube size.
  const boundX = rectHalfW + half;
  const boundY = rectHalfH + half;

  // cube edge touching / penetrating the rectangle?
  if (abs(localX) <= boundX && abs(localY) <= boundY) {
    // distance from center to the nearest inflated boundary
    const penX = boundX - abs(localX);
    const penY = boundY - abs(localY);

    if (penX < penY) {
      // reflect off the vertical face
      const side = localX >= 0 ? 1 : -1;
      p.position.x = width / 2 + side * boundX;
      p.velocity.x = -p.velocity.x * 0.8; // reflect + damp
    } else {
      // reflect off the horizontal face
      const side = localY >= 0 ? 1 : -1;
      p.position.y = height / 2 + side * boundY;
      p.velocity.y = -p.velocity.y * 0.8; // reflect + damp
    }
    p.birthTime = millis();
  }
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
  // resize 2D overlays so text/image hit-testing stays aligned with the canvas
  projectOverlay.resizeCanvas(width, height);
  projectOverlay.textFont(header);
  bioOverlay.resizeCanvas(width, height);
  bioOverlay.textFont(header);
  sizeLinksToFill(); // re-size the links to fill the new box width
  // update iframe sizing if visible
  if (vimeoIframe && vimeoIframe.elt && vimeoIframe.elt.style.display !== 'none') {
    showVimeoBackground();
  }
  for (let p of particles) {
    p.position.x = constrain(p.position.x, 0, width);
    p.position.y = constrain(p.position.y, 0, height);
  }
}

function createVimeoIframe() {
  // Create the iframe once; src is set in showProjectVideo (from click handler)
  vimeoIframe = createElement('iframe');
  vimeoIframe.attribute('frameborder', '0');
  vimeoIframe.attribute('allow', 'autoplay; fullscreen; picture-in-picture');
  vimeoIframe.attribute('allowfullscreen', '');

  // initial minimal styling; actual sizing done in showVimeoBackground to guarantee cover
  vimeoIframe.style('position', 'fixed');
  vimeoIframe.style('left', '50%');
  vimeoIframe.style('top', '50%');
  vimeoIframe.style('transform', 'translate(-50%,-50%)');
  vimeoIframe.style('object-fit', 'cover');
  vimeoIframe.style('pointer-events', 'none'); // keep canvas interactive
  vimeoIframe.style('z-index', '9999');        // visible above canvas when shown
  vimeoIframe.style('border', '0');
  vimeoIframe.hide(); // start hidden
}

function isGithubUrl(url) {
  return /^https?:\/\/(?:www\.)?github\.com\//i.test(url || '');
}

function isSoundcloudUrl(url) {
  return /^https?:\/\/(?:www\.|m\.)?soundcloud\.com\//i.test(url || '');
}

function youtubeVideoId(url) {
  const m = String(url || '').match(
    /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{11})/i
  );
  return m ? m[1] : null;
}

// Convert a Vimeo or YouTube URL to an embed URL. Other URLs are returned as-is.
function videoPlayerInfo(url) {
  const vimeo = String(url || '').match(/vimeo\.com\/(?:manage\/videos\/)?(\d+)/i);
  if (vimeo) {
    return {
      provider: 'vimeo',
      embedUrl: `https://player.vimeo.com/video/${vimeo[1]}?autoplay=1&loop=1&autopause=0`,
    };
  }
  const yt = youtubeVideoId(url);
  if (yt) {
    return {
      provider: 'youtube',
      embedUrl: `https://www.youtube.com/embed/${yt}?autoplay=1&loop=1&playlist=${yt}&playsinline=1&rel=0`,
    };
  }
  return { provider: 'other', embedUrl: url };
}

// Show a Vimeo or YouTube video full-screen (src is set here, inside the click
// handler, so the browser treats it as a user-gesture-initiated autoplay)
function showProjectVideo(videoUrl) {
  if (!vimeoIframe) return;
  // Hide the selectable text overlay while the video is up; it will be rebuilt
  // when we return to the launching project modal.
  hideProjectTextLayer();
  syncProjectLinks([]);
  // Stop gallery rendering and show the loading text FIRST,
  // then load the video — this prevents the "play" event arriving
  // before the loading text is up.
  videoMode = true;
  videoLoaded = false;

  const player = videoPlayerInfo(videoUrl);
  vimeoIframe.attribute('src', player.embedUrl);

  // Keep the iframe hidden until the video is actually ready, so the
  // loading text (drawn on the canvas at z-index 1) isn't covered by
  // the video iframe (z-index 9999) with its controls visible.
  const revealVideo = function () {
    if (videoLoaded) return; // already revealed
    videoLoaded = true;
    showVimeoBackground();
  };

  // fallback: reveal after 6 s even if the player never fires an event
  setTimeout(revealVideo, 6000);

  if (player.provider === 'vimeo' && typeof Vimeo !== 'undefined' && Vimeo.Player) {
    // Use the official Vimeo Player API to reliably detect playback start
    const onLoad = function () {
      vimeoIframe.elt.removeEventListener('load', onLoad);
      try {
        const vimeoPlayer = new Vimeo.Player(vimeoIframe.elt);
        // Both 'play' and 'loaded' dismiss the loading text and reveal the video
        vimeoPlayer.on('play', revealVideo);
        vimeoPlayer.on('loaded', revealVideo);
      } catch (e) {
        // API failed, fallback to the 6 s timeout above
      }
    };
    vimeoIframe.elt.addEventListener('load', onLoad);
  } else if (player.provider === 'youtube') {
    // YouTube has no lightweight event hook here; reveal once its iframe loads.
    const onLoad = function () {
      vimeoIframe.elt.removeEventListener('load', onLoad);
      revealVideo();
    };
    vimeoIframe.elt.addEventListener('load', onLoad);
  }
}

const VIDEO_ASPECT = 16 / 9; // adjust if your Vimeo video uses another aspect

function showVimeoBackground() {
  if (!vimeoIframe) return;

  // viewport
  const vw = Math.max(1, window.innerWidth);
  const vh = Math.max(1, window.innerHeight);

  // compute size that fully covers the viewport while preserving aspect ratio
  let w, h;
  if (vw / vh < VIDEO_ASPECT) {
    // viewport is narrower than video -> make width based on height
    h = vh;
    w = Math.ceil(h * VIDEO_ASPECT);
  } else {
    // viewport is wider (or equal) -> make height based on width
    w = vw;
    h = Math.ceil(w / VIDEO_ASPECT);
  }

  // apply centered oversize sizing (px ensures precise cover on narrow viewports)
  vimeoIframe.style('position', 'fixed');
  vimeoIframe.style('left', '50%');
  vimeoIframe.style('top', '50%');
  vimeoIframe.style('transform', 'translate(-50%,-50%)');
  vimeoIframe.style('width', `${w}px`);
  vimeoIframe.style('height', `${h}px`);
  vimeoIframe.style('min-width', '100vw');
  vimeoIframe.style('min-height', '100vh');
  vimeoIframe.style('object-fit', 'cover');
  vimeoIframe.style('pointer-events', 'none');
  vimeoIframe.style('z-index', '9999');
  vimeoIframe.show();
}

function hideVimeo() {
  if (!vimeoIframe) return;
  vimeoIframe.attribute('src', 'about:blank'); // unload the video so audio stops
  vimeoIframe.hide();
  videoMode = false;
}

function changeCubesToImages(showImages) {
  for (let p of particles) {
    p.showImage = showImages; // set to project image
    p.enforceMainRect = false; // allow free movement when showing images
  }
}

function expandCubesToGrid() {
  const cols = ceil(sqrt(particles.length));
  const rows = ceil(particles.length / cols);
  const gridW = width * 0.9;
  const gridH = height * 0.9;
  const cellW = gridW / cols;
  const cellH = gridH / rows;
  const startX = width / 2 - gridW / 2 + cellW / 2;
  const startY = height / 2 - gridH / 2 + cellH / 2;

  particles.forEach((p, i) => {
    const col = i % cols;
    const row = floor(i / cols);
    p.position.x = lerp(p.position.x, startX + col * cellW, 0.1);
    p.position.y = lerp(p.position.y, startY + row * cellH, 0.1);
    p.size = lerp(p.size, min(cellW, cellH) * 0.8, 0.1); // grow to fit grid cell
    p.velocity.mult(0.9); // slow down as they move to grid
    p.angle = lerp(p.angle, 0, 0.1); // reset rotation for better image display
  });
}

//yanked for now - do something else with hover

// function checkForMouseHoverOvercube(){
//   let hoveringAny = false;
//   for (let p of particles) {
//     const screenPos = createVector(p.position.x - width / 2, p.position.y - height / 2);
//     const d = dist(screenPos.x, screenPos.y, mouseX - width / 2, mouseY - height / 2);
//     if (d < p.size/2) {
//       // moveOneCubeToGrid(p); // mouse is hovering over this cube
//       changeCubesToImages(true); // show images when hovering any cube
//       expandCubesToGrid();
//       hoveringAny = true; 
//     }
//   }
//   if (!hoveringAny) {
//     changeCubesToImages(false); // revert to cubes when not hovering any
//     returnCubesToParticles(); // move cubes back to particle positions
//   }
// }

function moveOneCubeToGrid(p) {
  const cols = ceil(sqrt(particles.length));
  const rows = ceil(particles.length / cols);
  const gridW = width * 0.9;
  const gridH = height * 0.9;
  const cellW = gridW / cols;
  const cellH = gridH / rows;
  const startX = width / 2 - gridW / 2 + cellW / 2;
  const startY = height / 2 - gridH / 2 + cellH / 2;

  const i = particles.indexOf(p);
  const col = i % cols;
  const row = floor(i / cols);
  p.position.x = lerp(p.position.x, startX + col * cellW, 0.1);
  p.position.y = lerp(p.position.y, startY + row * cellH, 0.1);
  p.size = lerp(p.size, min(cellW, cellH) * 0.8, 0.1); // grow to fit grid cell
  p.velocity.mult(0.7); // slow down as it moves to grid
  p.angle = lerp(p.angle, 0, 0.1); // reset rotation for better image display
  p.showImage = true; // set to project image
  p.enforceMainRect = false; // allow free movement when showing image
} 

function returnCubesToParticles() {
  for (let p of particles) {
    p.showImage = false; // revert to colored cubes
    p.enforceMainRect = true; // keep particles in main content box
    p.size = lerp(p.size, width/20, 0.1); // shrink back to original size
  }
}

