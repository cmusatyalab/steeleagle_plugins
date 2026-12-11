# Developing the GCS

How the GCS is laid out, and how to add a feature: a page in the web UI and
the routes behind it. For running the GCS, see [README.md](README.md).

## Layout

| Where | What |
|---|---|
| `cmd/gcs/main.go` | `run()` builds every feature and lists their routes, by page |
| `cmd/gcs/routes.go` | `pages`, the routes of each page; `registerAPI`, which mounts them; the daemon-backed route builders (`controlRoutes`, `planRoutes`, …) |
| `cmd/gcs/daemon.go` | `daemonDeps`, everything built on the daemon connection (nil without one) |
| `cmd/gcs/testdata/routes.txt` | every route the GCS serves, kept up to date by `TestRouteTable` |
| `internal/<feature>/` | one package per feature: `daemons` (Orchestrate), `mission`, `flows`, `control`, `pins`, `metrics`, `rtc` (video), `presence`, `ai`, … |
| `internal/httpapi/` | what every route uses: `Route`, `Mount`, `JSON`, `Error`, `Decode` |
| `cmd/gcsmock/` | a mock daemon and vehicles, to run the GCS on a laptop |
| `web/src/app/` | the app shell: `App.jsx`, the page list `pages.jsx`, `PageHost.jsx`, the vehicle sidebar |
| `web/src/features/<feature>/` | one folder per page or feature, with its `api.js`, hooks, components and tests |
| `web/src/shared/` | what several features use: `api.js`, `toast.jsx`, `map/`, `flows/`, `vehicles/`, `missionUpload/`, `hooks/` |

## Adding a feature: the backend

1. **Write the handlers in the feature's package**, and list them in a
   `Routes() []httpapi.Route` method:

   ```go
   func (h *Handler) Routes() []httpapi.Route {
       return []httpapi.Route{
           {Pattern: "GET /api/widgets", Handler: h.serveList},
           {Pattern: "POST /api/widgets/add", Handler: h.serveAdd},
       }
   }
   ```

   Patterns are Go `ServeMux` patterns: `"METHOD /path"`, with
   `{name}` for path values.

2. **Answer with `internal/httpapi`:**
   - `httpapi.JSON(w, code, v)` for a JSON answer.
   - `httpapi.Error(w, code, detail)` for an error: `{"detail": "…"}`, which
     the web UI shows. Write the detail for the person using the UI.
   - `httpapi.Decode(w, r, limit, &v)` (or `DecodeStrict`, which also rejects
     unknown fields) to read a JSON body. On a bad body it has already
     answered 400, so just return when it gives false.
   - `httpapi.RPCError(w, err, hint)` for an error from a daemon call.

3. **If it needs the daemon**, build it in a function in `cmd/gcs/routes.go`
   that takes `d *daemonDeps`. When `d` is nil (no daemon), return
   `httpapi.Unavailable(routes, errNoDaemon.Error())`, the same patterns
   answering 503, so the UI can say why. See `orchestrationRoutes`.

4. **Add its routes to `pages`** in `cmd/gcs/routes.go`: a field for its page
   (or add to an existing one), the field in `pages.routes()`, and set it in
   `run()` (`cmd/gcs/main.go`) and in `testPages` (`cmd/gcs/main_test.go`).
   `TestRouteTable` fails if a page is left empty or out of `routes()`.

5. **Update the route table:**

   ```sh
   pixi run go test ./cmd/gcs -run TestRouteTable -update
   git diff cmd/gcs/testdata/routes.txt   # check it lists your new routes
   ```

6. **Test the handlers** in the package with `httptest`: mount `Routes()` on
   a `http.NewServeMux()` with `httpapi.Mount` and send requests, so path
   values (`{name}`) resolve as they do in the GCS. See `serve` in
   `internal/pins/http_test.go`.

## Adding a feature: the frontend

1. **Make a folder** `web/src/features/<feature>/`.

2. **Write an `api.js`** with one function per route, over
   `shared/api.js`. Each resolves to `{ data, error }`, and never throws:

   ```js
   import { get, post } from '../../shared/api.js';

   export async function fetchWidgets() {
       const { data, error } = await get('/api/widgets');
       return { data: error ? null : (data?.widgets ?? []), error };
   }
   ```

   `shared/api.js` also has `request` (any method, with `query` and
   `signal`), `result` (an answer's `{ data, error, aborted }`, for
   cancellable calls), `apiUrl` (an absolute URL, for `EventSource`, uploads
   and media) and `wsUrl` (a websocket URL). `error` is a sentence for the
   user, from the server's `detail` when it sent one.

3. **Keep state in hooks** (`useWidgets.js`) and keep the page component a
   host that lays out the parts. See `features/orchestrate/useDaemons.js`
   and `OrchestrationPage.jsx`.

4. **Show outcomes** with `useToast()` from `shared/toast.jsx`.

5. **Add the page** to `web/src/app/pages.jsx`: import it with
   `React.lazy`, so its code loads only when the page is first shown, and
   add an entry with an `id`, `label`, `icon` (a PrimeIcons class), a
   `mount` policy and a `render` function. The comment at the top of
   `pages.jsx` explains each.

   | `mount` | The page is… | Use it for |
   |---|---|---|
   | `always` | mounted at start, hidden when not shown | state that should survive switching pages |
   | `lazy` | mounted on its first visit, then kept | the same, for a heavy page |
   | `shown` | mounted only while shown | a page that streams or polls, which must stop when left |

## Which streaming format

| Need | Use | Example |
|---|---|---|
| The server sends text as it comes | Server-Sent Events | the chat (`internal/ai/chat/chat.go`, `features/ai/chat/hooks/useChatSessions.js`) |
| Progress of an upload or a deploy | NDJSON, one JSON event per line | mission upload (`internal/mission/upload.go`, `shared/missionUpload/missionUpload.js`) |
| Both sides talk, or a live connection | WebSocket | presence (`internal/presence`, `app/PresenceBar.jsx`); file uploads (`features/orchestrate/useFileUploads.js`) |
| Video | WebRTC | `internal/rtc`, `features/video/webrtcVideo.js` |

## Tests and checks

Run this before you push:

```sh
pixi run check                # go vet + eslint, then every Go and web test
```

`pixi run vuln` checks for known vulnerabilities (govulncheck and
`npm audit`). It needs network access, so it isn't part of `check`; run it
before a release or after changing dependencies.

For a faster loop while you work on one side:

```sh
pixi run test                 # builds, then every Go test
pixi run lint                 # go vet and eslint (0 warnings)
cd web
npx vitest run src/features/plan   # some web tests (or: pixi run web-test for all)
npx vite build
```

- Run Go commands through pixi (`pixi run go test ./internal/daemons`), which
  has the right Go and tools.
- Lint must show 0 problems, so a new warning stands out. A new "unused
  eslint-disable" warning means the React Compiler skipped a component:
  fix what it reports rather than disabling the rule.
- Web tests sit next to the code (`x.test.js` for `x.js`). Components are
  tested with jsdom (`// @vitest-environment jsdom` at the top).
- Install web dependencies with `pixi run web-deps`.

To try the UI on a laptop, run the GCS against the mock daemon:

```sh
pixi run mock                 # builds the GCS and the mock, then runs them
```

See "Mock harness" in [README.md](README.md) for what it serves.

## A worked example: Packages on the Orchestrate page

The Packages tab lists, installs and removes a daemon's packages.

**Backend:**
- `internal/daemons/packages.go`: the handlers (`servePackages`,
  `serveInstallPackage`, `serveRemovePackage`).
- `internal/daemons/daemons.go`: `Handler.Routes()`, which lists them with
  the rest of the Orchestrate page's routes.
- `cmd/gcs/routes.go`: `orchestrationRoutes`, which builds the handler on
  the daemon, or answers 503 without one.
- `cmd/gcs/main.go`: `run()` sets `Orchestrate` in `pages`.
- `internal/daemons/packages_test.go`: `TestPackageRoutes`.

**Frontend:**
- `web/src/features/orchestrate/api.js`: `fetchPackages`, `installPackage`,
  `removePackage`.
- `web/src/features/orchestrate/PackagesTab.jsx`: the tab, with
  `InstallPackageDialog.jsx`.
- `web/src/features/orchestrate/PackagesTab.test.jsx`: its tests.
- `web/src/app/pages.jsx`: the `orchestrate` entry.
