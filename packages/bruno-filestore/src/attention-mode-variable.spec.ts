import { ATTENTION_MODE_VARIABLE, hasAttentionMode, setAttentionMode } from '@usebruno/common/utils';
import { parseEnvironment, stringifyEnvironment } from './index';

const files = {
  bru: `vars {
  ~${ATTENTION_MODE_VARIABLE}: true
  host: http://x
  ~off: 1
}
vars:secret [
  token
]
color: #ff0000
`,
  yml: `name: production
color: "#ff0000"
variables:
  - name: ${ATTENTION_MODE_VARIABLE}
    value: "true"
    disabled: true
  - name: host
    value: http://x
  - name: off
    value: "1"
    disabled: true
  - secret: true
    name: token
`
};

// These parsers and serializers know nothing about Attention Mode, like the ones in other Bruno versions
describe.each(['bru', 'yml'] as const)('the Attention Mode variable in a .%s environment', (format) => {
  const parse = (content: string) => parseEnvironment(content, { format });
  const stringify = (environment: any) => stringifyEnvironment({ ...environment, name: 'production' }, { format });

  it('survives being read and saved, byte by byte', () => {
    const environment = parse(files[format]);

    expect(environment.variables[0]).toMatchObject({ name: ATTENTION_MODE_VARIABLE, value: 'true', enabled: false, secret: false });
    expect(hasAttentionMode(environment.variables)).toBe(true);
    expect(stringify(environment)).toBe(files[format]);
  });

  it('is all that marking the environment changes in the file', () => {
    const marked = parse(files[format]);
    const unmarked = stringify({ ...marked, variables: setAttentionMode(marked.variables, false) });

    expect(unmarked).not.toContain(ATTENTION_MODE_VARIABLE);
    const environment = parse(unmarked);
    expect(stringify({ ...environment, variables: setAttentionMode(environment.variables, true) })).toBe(files[format]);
  });
});
