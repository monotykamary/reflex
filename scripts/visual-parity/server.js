const a = {
  pane: "%1",
  name: "lm-coordinator",
  kind: "codex",
  status: "working",
  cwd: "/Users/test/reflex",
  title: "Review mobile layout",
  seq: 1,
  session: "reflex",
  profile: "tom",
};
const summary = { rev: 1, open: 2, urgent: 0 };
function state() {
  return {
    now: Date.now(),
    undo: 0,
    herdr: true,
    folders: 0,
    agents: [a],
    inbox: [],
    pending: [],
    receipts: [],
    feed: summary,
    version: 1,
  };
}
let input = "";
function feed() {
  let at = Date.now() - 120000;
  return {
    ok: true,
    ...summary,
    projects: [],
    posts: [1, 2].map(seq => ({
        id: "p" + seq,
        seq,
        at,
        updatedAt: at,
        source: "agent",
        kind: "update",
        status: "open",
        authorPane: a.pane,
        authorName: a.name,
        authorKind: a.kind,
        cwd: a.cwd,
        project: "reflex",
        machine: "",
        title: "Review mobile layout",
        body: "The latest build is ready. Please check the terminal width and the comment composer on your phone.",
        media: [
          { kind: "image", path: "/preview.png" },
          { kind: "image", path: "/slide.png" },
        ],
        options: [],
        mentions: [],
        tags: [],
        replies: [],
        userScore: 0,
        userUrgency: "",
        userReason: "",
        read: true,
      })),
  };
}
const paired = process.env.REFLEX_FIXTURE_TLS
  ? process.env.REFLEX_ANDROID_FIXTURE_TOKEN
  : process.env.REFLEX_SIM_FIXTURE_TOKEN;
Bun.serve({
  hostname: "127.0.0.1",
  port: process.env.REFLEX_FIXTURE_TLS ? 17994 : paired ? 19645 : 17992,
  tls: process.env.REFLEX_FIXTURE_TLS
    ? { key: Bun.file("test.key"), cert: Bun.file("test.crt") }
    : undefined,
  async fetch(req, s) {
    const u = new URL(req.url),
      p = u.pathname;
    console.log(req.method, p);
    if (paired) {
      const cookie = req.headers.get("cookie")?.split(/; */).includes("reflex_session=" + paired);
      const native = req.headers.get("authorization") === "Bearer " + paired;
      if (req.url.includes(paired) || (!cookie && (!native || p === "/" || p.startsWith("/desktop/"))))
        return new Response(null, {status: 401});
      if (p === "/api/desktops")
        return Response.json({ok: true, desktops: [{
          id: "this-mac", name: "Fixture Mac", local: true, online: true,
          phase: "ready", viewers: 0, relayAvailable: true, voxlInstalled: true,
        }]});
      if (p === "/desktop/this-mac/")
        return new Response(
          '<!doctype html><meta name="viewport" content="width=device-width"><div id="surface" tabindex="0"><canvas id="screen"></canvas></div><script src="/voxl-overlay.js"></script>',
          {headers: {"Content-Type": "text/html"}},
        );
    }
    if (
      s.upgrade(req, {
        data: {
          path: p,
          web: req.headers.get("user-agent")?.includes("AppleWebKit"),
        },
      })
    )
      return;
    if (p === "/") {
      const target = {
        comments: "[data-reel-thread]",
        terminal: "[data-open]",
      }[u.searchParams.get("view")];
      const js = target
        ? `<script>let id=setInterval(()=>{let el=document.querySelector('${target}');if(el){clearInterval(id);el.click()}},200)</script>`
        : "";
      return new Response(
        (await Bun.file("web/index.html").text()).replace(
          "</body>",
          js + "</body>",
        ),
        { headers: { "Content-Type": "text/html" } },
      );
    }
    if (p === "/api/fixture-input") return Response.json({input});
    if (p === "/api/media")
      return new Response(Bun.file(u.search.includes("slide.png") ? "web/icon-maskable-512.png" : "web/icon-512.png"));
    if (p.startsWith("/api/"))
      return Response.json(
        p === "/api/state"
          ? state()
          : p === "/api/feed"
            ? feed()
            : { ok: true, desktops: [], profiles: [], items: [] },
      );
    if (!/^\/[\w./-]+$/.test(p) || p.includes(".."))
      return new Response(null, { status: 404 });
    return new Response(Bun.file("web" + p));
  },
  websocket: {
    open(w) {
      if (!w.data.path.includes("term")) return w.send(JSON.stringify(state()));
      w.send(
        JSON.stringify({
          type: "state",
          owner: "phone",
          mode: "controller",
          ptyCols: 60,
          ptyRows: 42,
          gen: 1,
          macOpen: false,
        }),
      );
      const data =
        Array.from(
          { length: 90 },
          (_, i) => "Line " + (i + 1) + "  Review mobile layout",
        ).join("\r\n") + "\r\n❯ ";
      w.send(
        w.data.web
          ? new TextEncoder().encode(data)
          : JSON.stringify({ type: "data", data }),
      );
    },
    message(w, m) {
      const msg = JSON.parse(String(m));
      if (msg.type === "input") input = (input + msg.data).slice(-4096);
    },
  },
});
