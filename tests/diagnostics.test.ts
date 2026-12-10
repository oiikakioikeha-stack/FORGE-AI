import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { detectTestCommand, parseProblems, toProjectPath } from '../src/core/diagnostics';

describe('parseProblems', () => {
  it('python traceback', () => {
    const out = 'Traceback (most recent call last):\n  File "app/main.py", line 7, in <module>\n    x = 1/0\nZeroDivisionError: division by zero\n';
    expect(parseProblems(out)).toEqual([{ file: 'app/main.py', line: 7, severity: 'error', message: 'ZeroDivisionError: division by zero' }]);
  });
  it('gcc', () => {
    const p = parseProblems("src/a.c:10:5: error: expected ';' before 'return'");
    expect(p[0]).toMatchObject({ file: 'src/a.c', line: 10, column: 5, severity: 'error' });
  });
  it('tsc / msbuild', () => {
    const p = parseProblems("src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.\nProgram.cs(5,1): warning CS0168: unused");
    expect(p.map((x) => [x.file, x.line, x.severity])).toEqual([
      ['src/a.ts', 3, 'error'],
      ['Program.cs', 5, 'warning'],
    ]);
  });
  it('rustc', () => {
    const p = parseProblems('error[E0425]: cannot find value `y`\n --> src/main.rs:4:13\n');
    expect(p[0]).toMatchObject({ file: 'src/main.rs', line: 4, message: 'cannot find value `y`' });
  });
  it('go', () => {
    expect(parseProblems('./main.go:9: undefined: foo')[0]).toMatchObject({ file: './main.go', line: 9 });
  });
  it('ignores noise and urls', () => {
    expect(parseProblems('hello world\nhttps://example.com:8080/x')).toEqual([]);
  });
});

describe('paths and test detection', () => {
  it('maps tool paths to project paths', () => {
    expect(toProjectPath('/p', 'src/a.py')).toBe('src/a.py');
    expect(toProjectPath('/p', '/p/src/a.py')).toBe('src/a.py');
    expect(toProjectPath('/p', '/other/a.py')).toBeNull();
    expect(toProjectPath('/p', '../a.py')).toBeNull();
  });
  it('detects commands', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-det-'));
    try {
      expect(detectTestCommand(d)).toBeNull();
      fs.writeFileSync(path.join(d, 'test_x.py'), '');
      expect(detectTestCommand(d)).toBe('python -m pytest -q');
      fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run' } }));
      expect(detectTestCommand(d)).toBe('npm test');
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });
});
