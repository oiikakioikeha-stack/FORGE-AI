import * as fs from 'node:fs';
import * as path from 'node:path';

export interface Problem {
  file: string;
  line: number;
  column?: number;
  severity: 'error' | 'warning';
  message: string;
}

/** Extracts file:line locations from compiler / interpreter / test output. */
export function parseProblems(output: string): Problem[] {
  const problems: Problem[] = [];
  const seen = new Set<string>();
  const add = (p: Problem) => {
    const key = `${p.file}:${p.line}:${p.column ?? ''}:${p.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    problems.push(p);
  };
  const lines = output.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    let m: RegExpMatchArray | null;

    // Python traceback: File "x.py", line 12, in f   (message is on a following line)
    if ((m = l.match(/^\s*File "([^"]+)", line (\d+)/))) {
      let msg = 'Erro';
      for (let j = i + 1; j < Math.min(i + 6, lines.length); j++) {
        if (/^\w*(Error|Exception|Warning)\b.*:/.test(lines[j]) || /^\w+Error$/.test(lines[j])) {
          msg = lines[j].trim();
          break;
        }
      }
      add({ file: m[1], line: Number(m[2]), severity: 'error', message: msg });
      continue;
    }
    // gcc/clang/tsc(unix)/eslint-style: file:line:col: error: msg
    if ((m = l.match(/^(.+?):(\d+):(\d+):\s*(error|warning|fatal error)[:\s]\s*(.*)$/i))) {
      add({ file: m[1], line: Number(m[2]), column: Number(m[3]), severity: /warn/i.test(m[4]) ? 'warning' : 'error', message: m[5].trim() });
      continue;
    }
    // tsc: file(line,col): error TS1234: msg  /  MSBuild: file(line,col): error CS1002: msg
    if ((m = l.match(/^(.+?)\((\d+),(\d+)\):\s*(error|warning)\s+(\w+):\s*(.*)$/i))) {
      add({ file: m[1], line: Number(m[2]), column: Number(m[3]), severity: m[4].toLowerCase() === 'warning' ? 'warning' : 'error', message: `${m[5]}: ${m[6].trim()}` });
      continue;
    }
    // rustc: --> src/main.rs:3:5
    if ((m = l.match(/^\s*-->\s+(.+?):(\d+):(\d+)/))) {
      let msg = 'Erro';
      for (let j = i - 1; j >= Math.max(0, i - 3); j--) {
        const h = lines[j].match(/^(error|warning)(\[\w+\])?:\s*(.*)$/);
        if (h) {
          msg = h[3];
          add({ file: m[1], line: Number(m[2]), column: Number(m[3]), severity: h[1] as 'error' | 'warning', message: msg });
          msg = '';
          break;
        }
      }
      if (msg) add({ file: m[1], line: Number(m[2]), column: Number(m[3]), severity: 'error', message: msg });
      continue;
    }
    // Go / javac / generic: file:line: message
    if ((m = l.match(/^(.+?\.[A-Za-z0-9]+):(\d+):\s*(?:error:\s*)?(.+)$/)) && !/^\s*at\s/.test(l) && !/^https?:/i.test(l)) {
      add({ file: m[1], line: Number(m[2]), severity: 'error', message: m[3].trim() });
    }
  }
  return problems;
}

/** Turns a path printed by a tool into a project-relative path, or null when it is outside. */
export function toProjectPath(root: string, file: string): string | null {
  const abs = path.isAbsolute(file) ? file : path.resolve(root, file);
  const rel = path.relative(root, abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

/** Best-guess test/build command for the project, based on files present. */
export function detectTestCommand(root: string): string | null {
  const has = (f: string) => fs.existsSync(path.join(root, f));
  if (has('package.json')) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
      if (pkg.scripts?.test && !/no test specified/.test(pkg.scripts.test)) return 'npm test';
      if (pkg.scripts?.build) return 'npm run build';
    } catch {
      /* fall through */
    }
  }
  if (has('Cargo.toml')) return 'cargo test';
  if (has('go.mod')) return 'go test ./...';
  const entries = fs.readdirSync(root);
  if (entries.some((e) => e.endsWith('.sln') || e.endsWith('.csproj'))) return 'dotnet test';
  if (has('pytest.ini') || has('pyproject.toml') || has('setup.py') || has('tests') || entries.some((e) => /^test_.*\.py$/.test(e))) return 'python -m pytest -q';
  if (has('pom.xml')) return 'mvn test';
  if (has('build.gradle') || has('build.gradle.kts')) return 'gradle test';
  return null;
}
