import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeChange,
  type Node,
  type NodeChange,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useQuery } from '@tanstack/react-query';
import { Workflow, CircleAlert, Download, FlaskConical, LayoutTemplate, MousePointerClick, Plus, TriangleAlert, Upload } from 'lucide-react';
import { toast } from 'sonner';
import {
  FLOW_BUILTIN_VARIABLES,
  FLOW_EXPORT_FORMAT,
  FLOW_NODE_META,
  FLOW_PALETTE,
  FLOW_TEMPLATES,
  defaultHandle,
  flowExportSchema,
  flowNodeHandles,
  flowSchema,
  validateFlow,
  type Flow,
  type FlowNode,
  type FlowNodeType,
} from '@voxpilot/shared';
import { api } from '../../../../lib/api';
import { cn } from '../../../../lib/format';
import { Badge, Button, Modal, Tabs, useConfirm } from '../../../../components/ui';
import { TestConsole, type FlowProgress } from '../TestConsole';
import { FlowInspector } from './FlowInspector';
import { FlowUi, NODE_STYLE, handleLabel, nodeTypes } from './FlowNodes';
import { FLOW_COLORS } from './flow-theme';
import { Link } from 'react-router-dom';

type RFNode = Node<Record<string, unknown>>;

const rid = () => Math.random().toString(36).slice(2, 8);

export function toRFNodes(flow: Flow): RFNode[] {
  return flow.nodes.map((n) => ({ id: n.id, type: n.type, position: n.position, data: n.data as Record<string, unknown>, deletable: n.type !== 'start' || flow.nodes.filter((x) => x.type === 'start').length > 1 }));
}
export function edgeLabel(flow: Pick<Flow, 'nodes'>, source: string, handle: string | null | undefined): string {
  const src = flow.nodes.find((n) => n.id === source);
  if (!src || !handle) return '';
  return flowNodeHandles(src).length > 1 ? handleLabel(src, handle) : '';
}
export function toRFEdges(flow: Flow): Edge[] {
  return flow.edges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    sourceHandle: e.sourceHandle ?? (flow.nodes.find((n) => n.id === e.source) ? defaultHandle(flow.nodes.find((n) => n.id === e.source)!) : null),
    label: edgeLabel(flow, e.source, e.sourceHandle),
    type: 'smoothstep',
    markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
  }));
}
export function fromRF(nodes: RFNode[], edges: Edge[], variables: Flow['variables']): Flow {
  return {
    nodes: nodes.map((n) => ({ id: n.id, type: n.type as FlowNodeType, position: { x: Math.round(n.position.x), y: Math.round(n.position.y) }, data: n.data as FlowNode['data'] })),
    edges: edges.map((e) => ({ id: e.id, source: e.source, target: e.target, sourceHandle: e.sourceHandle ?? null })),
    variables,
  };
}

/** Canonical JSON of a flow as the canvas would emit it (avoids false “unsaved changes”). */
export const norm = (f: Flow) => JSON.stringify(fromRF(toRFNodes(f), toRFEdges(f), f.variables));

export function defaultData(type: FlowNodeType): FlowNode['data'] {
  switch (type) {
    case 'start':
      return { label: 'Greeting', text: 'Hi {{first_name}}, this is {{agent_name}} from {{company}}.' };
    case 'message':
      return { label: 'Message', text: '' };
    case 'question':
      return { label: 'Question', text: '', variable: `answer_${rid().slice(0, 4)}`, validation: 'any', retries: 2 };
    case 'condition':
      return { label: 'Condition', branches: [{ id: `b_${rid().slice(0, 5)}`, label: 'Yes', match: 'all', rules: [{ variable: 'last_utterance', op: 'is_yes', value: '' }] }] };
    case 'ai':
      return { label: 'AI conversation', instructions: '', maxTurns: 3 };
    case 'form':
      return { label: 'Form' };
    case 'api_call':
      return { label: 'API request', method: 'GET', url: 'https://', timeoutMs: 5000 };
    case 'tool':
      return { label: 'Tool', tool: 'book_appointment', config: { whenVariable: '' } };
    case 'transfer':
      return { label: 'Transfer', text: 'Let me connect you with a member of our team.', number: '' };
    case 'end':
      return { label: 'End call', text: 'Thanks for your time. Goodbye!' };
    case 'appointment':
      return { label: 'Book Appointment', text: 'When would you like to come in?', retries: 2 };
    case 'webhook':
      return { label: 'Webhook', url: 'https://', timeoutMs: 5000 };
    case 'delay':
      return { label: 'Delay', text: 'One moment please.', seconds: 2 };
    case 'play_audio':
      return { label: 'Play Audio' };
    case 'send_email':
      return { label: 'Send Email', to: '', subject: 'New lead: {{first_name}}', body: 'Hi team,\n\nDetails captured by the voice agent:\nName: {{first_name}} {{last_name}}\n' };
    case 'send_whatsapp':
      return { label: 'Send WhatsApp', config: { body: 'Hi {{first_name}}, thanks for speaking with {{company}}!' } };
  }
}

export function download(name: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export interface FlowBuilderProps {
  agentId: string;
  agentName: string;
  flow: Flow | null;
  greeting: string;
  ro: boolean;
  dirty: boolean;
  canCall: boolean;
  onChange: (flow: Flow) => void;
}

export function FlowBuilder(props: FlowBuilderProps) {
  return (
    <ReactFlowProvider>
      <Builder {...props} />
    </ReactFlowProvider>
  );
}

function Builder({ agentId, agentName, flow: flowProp, greeting, ro, dirty, canCall, onChange }: FlowBuilderProps) {
  const flow = useMemo<Flow>(() => flowProp ?? { nodes: [], edges: [], variables: [] }, [flowProp]);
  const rf = useReactFlow();
  const confirm = useConfirm();
  const wrapper = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [nodes, setNodes] = useState<RFNode[]>(() => toRFNodes(flow));
  const [edges, setEdges] = useState<Edge[]>(() => toRFEdges(flow));
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [panel, setPanel] = useState<'inspect' | 'test' | 'issues'>('inspect');
  const [progress, setProgress] = useState<FlowProgress | null>(null);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const lastEmitted = useRef(norm(flow));

  // External changes (discard, template, import, version restore) reset the canvas.
  useEffect(() => {
    const j = norm(flow);
    if (j === lastEmitted.current) return;
    lastEmitted.current = j;
    setNodes(toRFNodes(flow));
    setEdges(toRFEdges(flow));
  }, [flow]);

  // Canvas changes flow back into the agent draft (skipped mid-drag to keep dragging smooth).
  useEffect(() => {
    if (nodes.some((n) => n.dragging)) return;
    const next = fromRF(nodes, edges, flow.variables);
    const j = JSON.stringify(next);
    if (j === lastEmitted.current) return;
    lastEmitted.current = j;
    onChange(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes, edges]);

  const current = useMemo(() => fromRF(nodes, edges, flow.variables), [nodes, edges, flow.variables]);
  const validation = useMemo(() => validateFlow(current, { greeting }), [current, greeting]);
  const issuesByNode = useMemo(() => {
    const m: Record<string, { errors: number; warnings: number }> = {};
    for (const e of validation.errors) if (e.nodeId) (m[e.nodeId] ??= { errors: 0, warnings: 0 }).errors++;
    for (const w of validation.warnings) if (w.nodeId) (m[w.nodeId] ??= { errors: 0, warnings: 0 }).warnings++;
    return m;
  }, [validation]);
  const variables = useMemo(() => {
    const v = new Set<string>([...FLOW_BUILTIN_VARIABLES, ...flow.variables.map((x) => x.name)]);
    for (const n of current.nodes) {
      if (n.type === 'question' && n.data.variable) {
        v.add(n.data.variable);
        if (n.data.validation === 'date') v.add(`${n.data.variable}_iso`);
      }
      for (const s of n.data.saveAs ?? []) v.add(s.variable);
      if (n.type === 'api_call') v.add('api_status');
      if (n.type === 'appointment' || (n.type === 'tool' && ['book_appointment', 'check_availability', 'reschedule_appointment', 'cancel_appointment'].includes(n.data.tool ?? ''))) for (const x of ['booking_status', 'appointment_time', 'appointment_options']) v.add(x);
      if (n.type === 'webhook') v.add('webhook_status');
      if (n.type === 'send_email') v.add('email_status');
    }
    return [...v];
  }, [current, flow.variables]);
  const formsQ = useQuery({ queryKey: ['forms-for-agents'], queryFn: () => api.get<{ items: { id: string; name: string; isActive?: boolean }[] }>('/forms'), retry: false, staleTime: 60_000 });

  const ui = useMemo(() => ({ issues: issuesByNode, activeNodeId: progress?.currentNodeId ?? null, visited: new Set(progress?.path ?? []) }), [issuesByNode, progress]);
  const visitedEdges = useMemo(() => {
    const path = progress?.path ?? [];
    const set = new Set<string>();
    for (let i = 0; i < path.length - 1; i++) set.add(`${path[i]}→${path[i + 1]}`);
    return set;
  }, [progress]);
  const displayEdges = useMemo(
    () =>
      edges.map((e) => {
        const hot = visitedEdges.has(`${e.source}→${e.target}`);
        return { ...e, label: edgeLabel(current, e.source, e.sourceHandle), animated: hot, style: hot ? { stroke: '#10b981', strokeWidth: 2.5 } : { stroke: '#9aa1b9', strokeWidth: 1.6 } };
      }),
    [edges, visitedEdges, current],
  );

  const onNodesChange = useCallback((changes: NodeChange<RFNode>[]) => setNodes((nds) => applyNodeChanges(ro ? changes.filter((c) => c.type === 'select' || c.type === 'dimensions') : changes, nds)), [ro]);
  const onEdgesChange = useCallback((changes: EdgeChange[]) => setEdges((eds) => applyEdgeChanges(ro ? changes.filter((c) => c.type === 'select') : changes, eds)), [ro]);
  const onConnect = useCallback(
    (c: Connection) => {
      if (ro) return;
      setEdges((eds) => {
        // One connection per output: reconnecting an output replaces its previous edge.
        const kept = eds.filter((e) => !(e.source === c.source && (e.sourceHandle ?? null) === (c.sourceHandle ?? null)));
        return addEdge({ ...c, id: `e_${c.source}_${c.sourceHandle ?? 'next'}_${c.target}_${rid().slice(0, 4)}`, type: 'smoothstep', markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 } }, kept);
      });
    },
    [ro],
  );
  const isValidConnection = useCallback((c: Connection | Edge) => c.source !== c.target && nodes.find((n) => n.id === c.target)?.type !== 'start', [nodes]);

  const centerPosition = () => {
    const box = wrapper.current?.getBoundingClientRect();
    const p = box ? rf.screenToFlowPosition({ x: box.left + box.width / 2, y: box.top + box.height / 3 }) : { x: 0, y: 0 };
    return { x: Math.round(p.x - 115 + (Math.random() * 40 - 20)), y: Math.round(p.y + (Math.random() * 40 - 20)) };
  };
  const addNode = (type: FlowNodeType) => {
    const id = `${type}_${rid()}`;
    setNodes((nds) => [...nds.map((n) => ({ ...n, selected: false })), { id, type, position: centerPosition(), data: defaultData(type) as Record<string, unknown>, selected: true }]);
    setSelectedId(id);
    setPanel('inspect');
  };
  const updateData = (id: string, data: FlowNode['data']) => setNodes((nds) => nds.map((n) => (n.id === id ? { ...n, data: data as Record<string, unknown> } : n)));
  const deleteNode = (id: string) => {
    setNodes((nds) => nds.filter((n) => n.id !== id));
    setEdges((eds) => eds.filter((e) => e.source !== id && e.target !== id));
    setSelectedId(null);
  };
  const duplicateNode = (id: string) => {
    const n = nodes.find((x) => x.id === id);
    if (!n || n.type === 'start') return;
    const copyId = `${n.type}_${rid()}`;
    setNodes((nds) => [...nds.map((x) => ({ ...x, selected: false })), { ...n, id: copyId, selected: true, position: { x: n.position.x + 40, y: n.position.y + 60 }, data: structuredClone(n.data) }]);
    setSelectedId(copyId);
  };
  const focusNode = (id: string | null) => {
    if (!id) return;
    const n = nodes.find((x) => x.id === id);
    if (!n) return;
    setSelectedId(id);
    setNodes((nds) => nds.map((x) => ({ ...x, selected: x.id === id })));
    setPanel('inspect');
    void rf.setCenter(n.position.x + 115, n.position.y + 50, { zoom: 1.1, duration: 400 });
  };

  const replaceFlow = (next: Flow) => {
    lastEmitted.current = '';
    setNodes(toRFNodes(next));
    setEdges(toRFEdges(next));
    setSelectedId(null);
    setTimeout(() => void rf.fitView({ padding: 0.2, duration: 300 }), 50);
  };
  const exportFlow = () => {
    const clean = { ...current, nodes: current.nodes.map((n) => (n.type === 'api_call' ? { ...n, data: { ...n.data, headers: n.data.headers?.map((h) => (h.secret ? { ...h, value: '' } : h)) } } : n.data.formId ? { ...n, data: { ...n.data, formId: undefined } } : n)) };
    download(`${agentName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'flow'}.voxpilot-flow.json`, { format: FLOW_EXPORT_FORMAT, version: 1, flow: clean });
    toast.success('Flow exported — secrets and form links were removed');
  };
  const importFlow = async (file: File) => {
    try {
      if (file.size > 1_000_000) throw new Error('File is larger than 1 MB');
      const json = JSON.parse(await file.text());
      const parsed = json?.format === FLOW_EXPORT_FORMAT ? flowExportSchema.safeParse(json) : json?.format === 'voxpilot.agent' ? flowSchema.safeParse(json.agent?.config?.flow) : flowSchema.safeParse(json);
      if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? 'Not a VoxPilot flow file');
      const next = 'flow' in parsed.data ? parsed.data.flow : parsed.data;
      if (current.nodes.length > 1 && !(await confirm({ title: 'Replace the current flow?', message: 'The imported flow replaces everything on the canvas. Save afterwards to keep it.', confirmLabel: 'Replace' }))) return;
      replaceFlow(next);
      toast.success(`Imported ${next.nodes.length} nodes — review and save`);
    } catch (e) {
      toast.error(`Import failed: ${(e as Error).message}`);
    }
  };

  const selected = selectedId ? current.nodes.find((n) => n.id === selectedId) : undefined;
  const hasStart = current.nodes.some((n) => n.type === 'start');
  const issueCount = validation.errors.length + validation.warnings.length;

  return (
    <FlowUi.Provider value={ui}>
      <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="vp-card min-w-0 overflow-hidden">
          <div className="flex flex-wrap items-center gap-2 border-b border-ink-100 px-3 py-2.5">
            {!ro && (
              <Button size="xs" variant="outline" icon={LayoutTemplate} onClick={() => setTemplatesOpen(true)}>
                Templates
              </Button>
            )}
            {!ro && (
              <Button size="xs" variant="outline" icon={Upload} onClick={() => fileInput.current?.click()}>
                Import
              </Button>
            )}
            <Button size="xs" variant="outline" icon={Download} onClick={exportFlow}>
              Export
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void importFlow(f);
                e.target.value = '';
              }}
            />
            <Link to={`/app/flows/${agentId}`} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-brand-700 hover:bg-brand-50">
              <Workflow size={13} /> Open in Flow Builder
            </Link>
            <button type="button" onClick={() => setPanel('issues')} className="ml-auto inline-flex items-center gap-1.5">
              {validation.errors.length > 0 ? (
                <Badge tone="red" icon={CircleAlert}>
                  {validation.errors.length} error{validation.errors.length === 1 ? '' : 's'}
                </Badge>
              ) : (
                <Badge tone="green">Ready to publish</Badge>
              )}
              {validation.warnings.length > 0 && (
                <Badge tone="amber" icon={TriangleAlert}>
                  {validation.warnings.length}
                </Badge>
              )}
            </button>
          </div>
          {!ro && (
            <div className="vp-scroll flex gap-1.5 overflow-x-auto border-b border-ink-100 bg-ink-50/60 px-3 py-2" aria-label="Add a node">
              {(hasStart ? FLOW_PALETTE : (['start', ...FLOW_PALETTE] as FlowNodeType[])).map((t) => {
                const S = NODE_STYLE[t];
                return (
                  <button
                    key={t}
                    type="button"
                    title={FLOW_NODE_META[t].description}
                    onClick={() => addNode(t)}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-ink-200 bg-white px-2.5 py-1.5 text-xs font-medium text-ink-700 shadow-xs transition hover:border-brand-300 hover:text-brand-700"
                  >
                    <span className={cn('inline-flex h-5 w-5 items-center justify-center rounded-md', S.chip)}>
                      <S.icon size={12} />
                    </span>
                    {FLOW_NODE_META[t].label}
                  </button>
                );
              })}
            </div>
          )}
          <div ref={wrapper} className="h-[440px] w-full sm:h-[600px]">
            <ReactFlow
              nodes={nodes}
              edges={displayEdges}
              nodeTypes={nodeTypes}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              isValidConnection={isValidConnection}
              onNodeClick={(_, n) => {
                setSelectedId(n.id);
                setPanel('inspect');
              }}
              onPaneClick={() => setSelectedId(null)}
              nodesDraggable={!ro}
              nodesConnectable={!ro}
              edgesReconnectable={false}
              deleteKeyCode={ro ? null : ['Backspace', 'Delete']}
              fitView
              fitViewOptions={{ padding: 0.2 }}
              minZoom={0.2}
              maxZoom={1.75}
              proOptions={{ hideAttribution: true }}
            >
              <Background gap={20} size={1.2} color="#dcd7f5" />
              <Controls showInteractive={false} position="bottom-left" />
              <MiniMap pannable zoomable className="!hidden sm:!block" nodeColor={(n) => FLOW_COLORS[n.type as FlowNodeType]?.hex ?? '#8b5cf6'} maskColor="rgb(246 243 255 / 0.7)" />
            </ReactFlow>
          </div>
        </div>

        <div className="vp-card min-w-0 self-start xl:sticky xl:top-24">
          <div className="px-3 pt-2">
            <Tabs
              value={panel}
              onChange={(v) => setPanel(v as typeof panel)}
              tabs={[
                { id: 'inspect', label: 'Inspector', icon: MousePointerClick },
                { id: 'test', label: 'Test flow', icon: FlaskConical },
                { id: 'issues', label: 'Issues', icon: TriangleAlert, count: issueCount },
              ]}
            />
          </div>
          <div className={cn('p-4', panel === 'test' && 'p-0')}>
            {panel === 'inspect' &&
              (selected ? (
                <FlowInspector
                  key={selected.id}
                  node={selected}
                  issues={validation.errors.filter((e) => e.nodeId === selected.id)}
                  variables={variables}
                  forms={formsQ.data?.items.filter((f) => f.isActive !== false)}
                  formsError={formsQ.isError}
                  flowId={agentId}
                  ro={ro}
                  onChange={(data) => updateData(selected.id, data)}
                  onDelete={() => deleteNode(selected.id)}
                  onDuplicate={() => duplicateNode(selected.id)}
                  onRemoveHandle={(h) => setEdges((eds) => eds.filter((e) => !(e.source === selected.id && e.sourceHandle === h)))}
                />
              ) : (
                <div className="space-y-3 py-6 text-center">
                  <MousePointerClick className="mx-auto text-brand-400" size={28} />
                  <p className="text-sm font-medium text-ink-800">Select a node to edit it</p>
                  <p className="text-xs text-ink-500">Add steps from the palette, then drag from a node’s bottom handle to the next step. Every output needs a connection; conditions get one output per branch plus Else.</p>
                  {!ro && (
                    <Button size="sm" variant="secondary" icon={Plus} onClick={() => addNode('message')}>
                      Add a message
                    </Button>
                  )}
                </div>
              ))}
            {panel === 'test' && (
              <div>
                {dirty && <p className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800">Save the flow first — the test runs the last saved version.</p>}
                <TestConsole agentId={agentId} dirty={false} canCall={canCall} agentType="flow" onFlowProgress={setProgress} className="h-[560px] !rounded-none !border-0 !shadow-none" />
              </div>
            )}
            {panel === 'issues' && (
              <div className="space-y-2">
                {issueCount === 0 && <p className="py-6 text-center text-sm text-emerald-700">No issues — this flow is ready to publish.</p>}
                {[...validation.errors.map((e) => ({ ...e, level: 'error' as const })), ...validation.warnings.map((w) => ({ ...w, level: 'warning' as const }))].map((i, k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => focusNode(i.nodeId)}
                    className={cn('flex w-full items-start gap-2 rounded-xl border px-3 py-2 text-left text-xs', i.level === 'error' ? 'border-red-200 bg-red-50 text-red-800' : 'border-amber-200 bg-amber-50 text-amber-800')}
                  >
                    {i.level === 'error' ? <CircleAlert size={14} className="mt-0.5 shrink-0" /> : <TriangleAlert size={14} className="mt-0.5 shrink-0" />}
                    <span className="min-w-0">{i.message}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      <Modal open={templatesOpen} onClose={() => setTemplatesOpen(false)} size="lg" icon={LayoutTemplate} title="Start from a flow template" description="Replaces the canvas. Review the phone numbers and texts, then save.">
        <div className="grid gap-3 sm:grid-cols-2">
          {FLOW_TEMPLATES.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={async () => {
                if (current.nodes.length > 1 && !(await confirm({ title: `Use “${t.name}”?`, message: 'The template replaces the current flow on the canvas.', confirmLabel: 'Use template' }))) return;
                replaceFlow(structuredClone(t.flow));
                setTemplatesOpen(false);
                toast.success('Template applied — save to keep it');
              }}
              className="rounded-2xl border border-ink-200 p-4 text-left transition hover:border-brand-400 hover:bg-brand-50/40"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-ink-900">{t.name}</span>
                <Badge tone="brand">{t.category}</Badge>
              </div>
              <p className="mt-1 text-sm text-ink-500">{t.description}</p>
              <p className="mt-2 text-xs text-ink-400">{t.flow.nodes.length} steps</p>
            </button>
          ))}
        </div>
      </Modal>
    </FlowUi.Provider>
  );
}
