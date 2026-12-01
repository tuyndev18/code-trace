import type { DiagramDocument, DiagramEdge, DiagramNode, Exercise } from './types';

/** Keep learner/authored text on one PlantUML source line, including directive-like input. */
function text(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/[\r\n]+/g, '\\n').replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[<>@!"]/g, (character) => `<U+${character.charCodeAt(0).toString(16).padStart(4, '0').toUpperCase()}>`);
}

function quoted(value: string): string { return `"${text(value)}"`; }

/** Native PlantUML source only; exporting never contacts a rendering service. */
export function diagramToPlantUml(exercise: Exercise, document: DiagramDocument, title: string): string {
  const nodes = document.nodes.map((id) => exercise.nodes.find((node) => node.id === id)).filter((node): node is DiagramNode => Boolean(node));
  const aliases = new Map(nodes.map((node, i) => [node.id, `n${i + 1}`]));
  const edges = document.edges.filter((edge) => aliases.has(edge.from) && aliases.has(edge.to));
  const actions = new Map(exercise.actions.map((item) => [item.id, item.label]));
  const branches = new Map(exercise.branches.map((item) => [item.id, item.label]));
  const label = (edge: DiagramEdge) => text(`${actions.get(edge.action) ?? edge.action}${edge.branch !== 'main' ? ` [${branches.get(edge.branch) ?? edge.branch}]` : ''}`);
  const lines = ['@startuml', `title ${text(title)}`, 'skinparam shadowing false'];

  if (exercise.kind === 'sequence') {
    for (const node of nodes) {
      const type = node.role === 'actor' ? 'actor' : node.role === 'database' ? 'database' : 'participant';
      lines.push(`${type} ${quoted(node.label)} as ${aliases.get(node.id)}`);
    }
    let currentBranch: string | undefined;
    for (const edge of edges) {
      if (edge.branch !== currentBranch) {
        if (currentBranch !== undefined) lines.push('end');
        currentBranch = edge.branch;
        lines.push(`group ${text(branches.get(edge.branch) ?? edge.branch)}`);
      }
      const arrow = edge.relation === 'return' ? '-->' : edge.relation === 'async' ? '->>' : '->';
      lines.push(`${aliases.get(edge.from)} ${arrow} ${aliases.get(edge.to)} : ${text(actions.get(edge.action) ?? edge.action)}`);
    }
    if (currentBranch !== undefined) lines.push('end');
  } else if (exercise.kind === 'usecase') {
    lines.push('left to right direction');
    for (const node of nodes.filter((node) => node.role === 'actor')) lines.push(`actor ${quoted(node.label)} as ${aliases.get(node.id)}`);
    lines.push('rectangle "Phạm vi hệ thống" {');
    for (const node of nodes.filter((node) => node.role !== 'actor')) lines.push(`  usecase ${quoted(node.label)} as ${aliases.get(node.id)}`);
    lines.push('}');
    for (const edge of edges) {
      const arrow = edge.relation === 'association' ? '--' : '..>';
      const relation = edge.relation === 'include' || edge.relation === 'extend' ? `<<${edge.relation}>>\\n${label(edge)}` : label(edge);
      lines.push(`${aliases.get(edge.from)} ${arrow} ${aliases.get(edge.to)} : ${relation}`);
    }
  } else if (exercise.kind === 'state') {
    lines.push('hide empty description');
    const endpoint = (id: string) => {
      const node = nodes.find((item) => item.id === id)!;
      return node.role === 'initial' || node.role === 'final' ? '[*]' : aliases.get(id)!;
    };
    for (const node of nodes.filter((node) => node.role !== 'initial' && node.role !== 'final')) lines.push(`state ${quoted(node.label)} as ${aliases.get(node.id)}`);
    for (const edge of edges) lines.push(`${endpoint(edge.from)} --> ${endpoint(edge.to)} : ${label(edge)}`);
  } else {
    // The legacy activity syntax supports named action nodes and explicit edges,
    // preserving retries/merges instead of inventing a structured happy path.
    const declared = new Set<string>();
    const endpoint = (id: string): string => {
      const node = nodes.find((item) => item.id === id)!;
      if (node.role === 'initial' || node.role === 'final') return '(*)';
      if (declared.has(id)) return aliases.get(id)!;
      declared.add(id);
      return `${quoted(node.label)} as ${aliases.get(id)}`;
    };
    const guard = (value: string) => value.replace(/\[/g, '(').replace(/\]/g, ')');
    const emitLink = (edge: DiagramEdge) => {
      const from = endpoint(edge.from);
      const target = nodes.find((node) => node.id === edge.to)!;
      if (target.role !== 'decision' || declared.has(target.id)) {
        lines.push(`${from} -->[${guard(label(edge))}] ${endpoint(target.id)}`);
        return;
      }
      declared.add(target.id);
      lines.push(`${from} -->[${guard(label(edge))}] if ${quoted(target.label)} as ${aliases.get(target.id)} then`);
      lines.push('endif');
    };
    const remaining = [...edges];
    while (remaining.length) {
      // Declare a decision through an incoming link before using its alias as a
      // source. This also handles learner edges entered out of traversal order.
      const index = remaining.findIndex((edge) => nodes.find((node) => node.id === edge.from)?.role !== 'decision' || declared.has(edge.from));
      if (index < 0) break;
      emitLink(remaining.splice(index, 1)[0]);
    }
    // A disconnected decision-only cycle has no entry point. Export its selected
    // edges as named actions so the incomplete learner model is still readable.
    for (const edge of remaining) emitLink(edge);
    for (const node of nodes.filter((node) => node.role !== 'initial' && node.role !== 'final' && !declared.has(node.id))) {
      // A hidden self-link lays out an unconnected action without a visible
      // relationship that the learner did not draw.
      lines.push(`${endpoint(node.id)} -[hidden]-> ${aliases.get(node.id)}`);
    }
  }
  lines.push('@enduml', '');
  return lines.join('\n');
}
