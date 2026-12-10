// Package mission serves the Plan page's Mission Builder: the mission graph
// it draws, the mission DSL, compiling missions, and sending them to
// vehicles. Service.Routes lists the compiler routes, which need no daemon,
// and Uploads.Routes the upload and deploy routes, which do; each handler's
// doc comment gives its request and response.
//
// The files, by job:
//   - graph.go: the mission graph (Graph) and its structural checks;
//     bindings.go: checking a mission's cameras and engines against its
//     vehicle and flow.
//   - The mission DSL, as graph → AST → DSL text and back (tested in
//     translate_test.go): typeindex.go, the SDK's type registry (TypeIndex);
//     schema.go, the Plan page's palette and fields (/api/schema);
//     graph_ast.go, graph → AST; dsl_render.go, AST → DSL text; astjson.go,
//     DSL text → AST; ast_graph.go, AST → graph; geojson.go, the Map tab's
//     features as the compiler takes them.
//   - compiler.go: compiling missions with the SDK (CompilerConfig, Compiler);
//     sdkextension/: the GCS's own ClimbToAltitude action, built into the
//     missions that use it.
//   - routes.go: the Service (NewService) and its compiler routes, and
//     CompileGraph; draft.go: the planning context every compile, build and
//     parse resolves its vehicle and flow from (PlanningContext,
//     validationTarget), and checking missions the AI features draft
//     (CheckDraft).
//   - upload.go: the upload and deploy routes; send.go: sending a binary to a
//     vehicle; elf.go: checking an uploaded binary.
//   - compile_on_vehicle.go: deploying missions the AI features draft
//     (Inferred Mission, chat) by compiling them on the vehicle.
package mission
