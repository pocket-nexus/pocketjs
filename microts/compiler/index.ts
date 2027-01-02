// The programmatic interface of the compiler. Nothing here reads the file system: the caller
// passes a SourceHost, of which driver/source-host-node.ts has the one for a process.

export { type Compilation, compile, type CompileInput, compileMir, type CompileMirInput, DUMPS, type Products, STAGES } from "./driver/compile.ts";
export type { AppSettings, ConstantValue, FrameworkId, LintLevel, LintName, RegexpForm, TargetConfig, TargetSettings } from "./driver/app-config.ts";
export type { CompileOptions } from "./driver/options.ts";
export type { PipelineOutcome, PipelineResult, StageTiming } from "./driver/pipeline.ts";
export type { Session } from "./driver/session.ts";
export { memorySourceHost, type MemoryHostOptions, type SourceHost } from "./driver/source-host.ts";
export { CompilerBug } from "./support/assert.ts";
export { CODES, type DiagCode } from "./support/codes.ts";
export { type Diagnostic, type DiagnosticJson, type DiagnosticLabel, renderDiagnostic, type Severity, toJson } from "./support/diag.ts";
