import { api } from './dom';
import { LocalInfo, LocalStatus, bus, state } from './state';

/** Busca de novo tudo sobre a IA local (modelos instalados, status, espaço em disco…). */
export async function refreshLocal(): Promise<void> {
  state.local = await api<LocalInfo>('local:info');
  bus.emit('local-changed');
}

/** Guarda o status recebido do processo principal. Devolve true se a fase mudou (aí vale rebuscar os detalhes). */
export function applyStatus(s: LocalStatus): boolean {
  const changed = !state.local || state.local.status.phase !== s.phase;
  if (state.local) state.local.status = s;
  bus.emit('local-status', s);
  return changed;
}

/** Mostra "instalando" já no clique; o primeiro aviso real do motor chega logo depois. */
export function markInstalling(): void {
  state.local.status = {
    phase: 'installing',
    progress: { stage: 'runtime', step: 1, steps: 2, phase: 'lookup', label: 'Preparando…', done: 0, total: 0, speedBps: 0, etaSec: null },
  };
  bus.emit('local-status', state.local.status);
}
