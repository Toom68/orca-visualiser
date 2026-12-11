import type { DevinDbProbe, ExecutableProbe, MachineStatus, RemoteEnvironmentsProbe } from '../shared/contract';

const looked = (path: string, outcome = 'missing') => [{ kind: 'standard', path, outcome }];

function exe(state: ExecutableProbe['state'], version: string | null, path: string | null): ExecutableProbe {
  return {
    state,
    found: state !== 'missing',
    usable: state === 'ok',
    version,
    runtimeVersion: version,
    runtimeState: state === 'ok' ? 'ready' : null,
    path,
    source: path ? 'standard' : null,
    looked: path ? looked(path, 'found') : [],
    error: state === 'ok' ? null : state === 'below-minimum' ? 'below verified floor' : 'not usable',
  };
}

function db(readable: boolean): DevinDbProbe {
  return {
    state: readable ? 'ok' : 'missing',
    found: readable,
    readable,
    path: readable ? 'C:/Users/example/AppData/Roaming/devin/cli/sessions.db' : null,
    looked: looked('C:/Users/example/AppData/Roaming/devin/cli/sessions.db', readable ? 'found' : 'missing'),
    error: readable ? null : 'Devin sessions.db not found',
  };
}

const noRemotes: RemoteEnvironmentsProbe = { state: 'ok', error: null, environments: [] };

export function machineStatusExample(kind: 'healthy' | 'no-orca' | 'partial'): MachineStatus {
  const base = {
    checkedAtMs: Date.now(),
    elapsedMs: 640,
    minimumOrcaVersion: '1.4.292',
    minimumVersionReason: '1.4.292 is the verified parser baseline.',
    remotes: noRemotes,
    settings: {},
  };
  if (kind === 'no-orca') {
    return {
      ...base,
      orca: { ...exe('missing', null, null), looked: [ { kind: 'path', path: 'PATH/orca.exe', outcome: 'missing' }, { kind: 'standard', path: 'C:/Users/example/AppData/Local/Programs/orca/resources/bin/orca.exe', outcome: 'missing' } ], error: 'Orca CLI not found' },
      git: exe('ok', '2.54.0', 'C:/Program Files/Git/cmd/git.exe'),
      devinDb: db(false),
    };
  }
  if (kind === 'partial') {
    return {
      ...base,
      orca: exe('ok', '1.4.292', 'C:/Users/example/AppData/Local/Programs/orca/resources/bin/orca.exe'),
      git: exe('ok', '2.54.0', 'C:/Program Files/Git/cmd/git.exe'),
      devinDb: db(false),
    };
  }
  return {
    ...base,
    orca: exe('ok', '1.4.292', 'C:/Users/example/AppData/Local/Programs/orca/resources/bin/orca.exe'),
    git: exe('ok', '2.54.0', 'C:/Program Files/Git/cmd/git.exe'),
    devinDb: db(true),
  };
}
