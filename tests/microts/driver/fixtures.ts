import { Session, type SessionInput } from "../../../microts/compiler/driver/session.ts";
import { memorySourceHost } from "../../../microts/compiler/driver/source-host.ts";

/** A valid Solid application in memory; `input` replaces parts of it. */
export function memorySession(input: Partial<SessionInput> = {}): Session {
  return new Session({
    app: { rootDir: "/app", entry: "/app/App.tsx", framework: "solid" },
    host: memorySourceHost({ "/app/App.tsx": "export default function App() {}" }),
    ...input,
  });
}

/** "MT0001 message" of each diagnostic in report order. */
export function reported(session: Session): string[] {
  return session.diagnostics.all().map((d) => `${d.code} ${d.message}`);
}
