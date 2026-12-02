import type { PortReport } from './analyze.ts';
import { RULES, MISSING_LIBSOCKET } from './rules.ts';

/** SARIF 2.1.0 so QNX findings show up in GitHub code scanning and other tools. */
export function toSarif(report: PortReport, toolVersion = '0.1.0'): object {
  const all = [...RULES, MISSING_LIBSOCKET];
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'forze-qnx',
            version: toolVersion,
            informationUri: 'https://github.com/Arham-Begani/Forze_IDE',
            rules: all.map((r) => ({
              id: r.id,
              name: r.title,
              shortDescription: { text: r.title },
              fullDescription: { text: r.why },
              help: { text: r.fix },
              defaultConfiguration: { level: r.severity === 'info' ? 'note' : r.severity },
            })),
          },
        },
        results: report.findings.map((f) => ({
          ruleId: f.ruleId,
          level: f.severity === 'info' ? 'note' : f.severity,
          message: { text: `${f.title}. ${f.fix}` },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: f.path },
                region: { startLine: f.line, startColumn: f.column },
              },
            },
          ],
        })),
      },
    ],
  };
}
