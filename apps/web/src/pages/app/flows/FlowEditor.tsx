import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Background,
  BackgroundVariant,
  Controls,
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
import { toast } from 'sonner';
import { ArrowLeft, CircleAlert, CircleHelp, GitBranch, Info, Play, Plus, Save, TriangleAlert, Workflow, X } from 'lucide-react';
import { FLOW_BUILTIN_VARIABLES, FLOW_NODE_META, FLOW_PALETTE, defaultHandle, flowNodeHandles, validateFlow, type AgentConfig, type Flow, type FlowNode, type FlowNodeType, type FlowValidation } from '@voxpilot/shared';
import { api, errorMessage } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { cn } from '../../../lib/format';
import { Badge, Button, ErrorState, Modal, Select, Skeleton, Switch, useConfirm } from '../../../components/ui';
import { TestConsole, type FlowProgress } from '../agents/TestConsole';
import { FlowInspector } from '../agents/flow/FlowInspector';
import { FlowUi, NODE_STYLE, nodeTypes } from '../agents/flow/FlowNodes';
import { FLOW_COLORS } from '../agents/flow/flow-theme';
import { defaultData, edgeLabel, fromRF, norm, toRFNodes } from '../agents/flow/FlowBuilder';
import { useFlowActive, type VoiceAgentOption } from './FlowsPage';

interface AgentDetail {
  id: string;
  name: string;
  description: string;
  agentType: string;
  status: string;
  publishedVersion: number | null;
  hasUnpublishedChanges: boolean;
  config: AgentConfig;
  flowValidation: FlowValidation | null;
}
interface Draft {
  name: string;
  description: string;
  config: AgentConfig;
}
type RFNode = Node<Record<string, unknown>>;

const rid = () => Math.random().toString(36).slice(2, 8);
const EDGE_STYLE = { stroke: '#14b8a6', strokeWidth: 2, strokeDasharray: '6 5' };
const DRAG_MIME = 'application/x-voxpilot-node';

function toEdges(flow: Flow): Edge[] {
  return flow.edges.map((e) => {
    const src = flow.nodes.find((n) => n.id === e.source);
    return { id: e.id, source: e.source, target: e.target, sourceHandle: e.sourceHandle ?? (src ? defaultHandle(src) : null), label: edgeLabel(flow, e.source, e.sourceHandle), animated: true, style: EDGE_STYLE };
  });
}

export default function FlowEditorPage() {
  const { id } = useParams();
  if (!id) return null;
  return (
    <ReactFlowProvider>
      <Editor id={id} />
    </ReactFlowProvider>
  );
}

function Editor({ id }: { id: string }) {
  const { can } = useAuth();
  const manage = can('agents.manage');
  const ro = !manage;
  const qc = useQueryClient();
  const nav = useNavigate();
  const confirm = useConfirm();
  const [params, setParams] = useSearchParams();
  const rf = useReactFlow();
  const wrapper = useRef<HTMLDivElement>(null);

  const q = useQuery({ queryKey: ['agent', id], queryFn: () => api.get<AgentDetail>(`/agents/${id}`) });
  const agent = q.data;
  const voices = useQuery({ queryKey: ['flow-voice-agents'], queryFn: () => api.get<{ items: VoiceAgentOption[] }>('/flows/voice-agents') });
  const formsQ = useQuery({ queryKey: ['forms-for-agents'], queryFn: () => api.get<{ items: { id: string; name: string; isActive?: boolean }[] }>('/forms'), retry: false, staleTime: 60_000 });

  const original = useMemo<Draft | null>(() => (agent ? { name: agent.name, description: agent.description, config: agent.config } : null), [agent]);
  const [meta, setMeta] = useState<{ name: string; description: string; voiceAgentId: string | null }>({ name: '', description: '', voiceAgentId: null });
  const [nodes, setNodes] = useState<RFNode[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);
  const [baseline, setBaseline] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [panel, setPanel] = useState<'none' | 'test' | 'issues'>(params.get('test') ? 'test' : 'none');
  const [progress, setProgress] = useState<FlowProgress | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [testKey, setTestKey] = useState(0);

  const variables = original?.config.flow?.variables ?? [];
  const current = useMemo(() => fromRF(nodes, edges, variables), [nodes, edges, variables]);

  // Load / reset from the server copy.
  useEffect(() => {
    if (!original) return;
    const flow = original.config.flow ?? { nodes: [], edges: [], variables: [] };
    setMeta({ name: original.name, description: original.description, voiceAgentId: original.config.voiceAgentId ?? null });
    setNodes(toRFNodes(flow));
    setEdges(toEdges(flow));
    setBaseline(JSON.stringify({ n: original.name, d: original.description, v: original.config.voiceAgentId ?? null, f: norm(flow) }));
  }, [original]);

  const snapshot = JSON.stringify({ n: meta.name, d: meta.description, v: meta.voiceAgentId, f: JSON.stringify(current) });
  const dirty = !!original && !nodes.some((n) => n.dragging) && snapshot !== baseline;

  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => {
      if (dirty) e.preventDefault();
    };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  // In-app navigation (sidebar, header, breadcrumbs…): the app has no data router, so intercept link clicks
  // in the capture phase and ask before leaving with unsaved changes.
  useEffect(() => {
    if (!dirty) return;
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      e.preventDefault();
      e.stopPropagation();
      void confirm({ title: 'Leave without saving?', message: 'Your changes to this flow will be lost.', confirmLabel: 'Discard changes', tone: 'danger' }).then((ok) => {
        if (ok) nav(url.pathname + url.search + url.hash);
      });
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [dirty, confirm, nav]);

  const validation = useMemo(() => validateFlow(current, { greeting: original?.config.greeting }), [current, original]);
  const issuesByNode = useMemo(() => {
    const m: Record<string, { errors: number; warnings: number }> = {};
    for (const e of validation.errors) if (e.nodeId) (m[e.nodeId] ??= { errors: 0, warnings: 0 }).errors++;
    for (const w of validation.warnings) if (w.nodeId) (m[w.nodeId] ??= { errors: 0, warnings: 0 }).warnings++;
    return m;
  }, [validation]);
  const varNames = useMemo(() => {
    const v = new Set<string>([...FLOW_BUILTIN_VARIABLES, ...variables.map((x) => x.name)]);
    for (const n of current.nodes) {
      if (n.type === 'question' && n.data.variable) v.add(n.data.variable);
      for (const s of n.data.saveAs ?? []) v.add(s.variable);
      if (n.type === 'api_call') v.add('api_status');
      if (n.type === 'appointment' || n.type === 'tool') for (const x of ['booking_status', 'appointment_time', 'appointment_options']) v.add(x);
      if (n.type === 'webhook') v.add('webhook_status');
      if (n.type === 'send_email') v.add('email_status');
    }
    return [...v];
  }, [current, variables]);
  const ui = useMemo(() => ({ issues: issuesByNode, activeNodeId: progress?.currentNodeId ?? null, visited: new Set(progress?.path ?? []), variant: 'solid' as const }), [issuesByNode, progress]);
  const displayEdges = useMemo(() => edges.map((e) => ({ ...e, label: undefined })), [edges, current]);

  const save = useMutation({
    mutationFn: () => api.patch(`/agents/${id}`, { name: meta.name.trim(), description: meta.description, config: { ...original!.config, voiceAgentId: meta.voiceAgentId, flow: current } }),
    onSuccess: () => {
      toast.success('Flow saved');
      qc.invalidateQueries({ queryKey: ['agent', id] });
      qc.invalidateQueries({ queryKey: ['flows'] });
      qc.invalidateQueries({ queryKey: ['agents'] });
      setTestKey((k) => k + 1);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const active = useFlowActive();

  const onNodesChange = useCallback((changes: NodeChange<RFNode>[]) => setNodes((nds) => applyNodeChanges(ro ? changes.filter((c) => c.type === 'select' || c.type === 'dimensions') : changes, nds)), [ro]);
  const onEdgesChange = useCallback((changes: EdgeChange[]) => setEdges((eds) => applyEdgeChanges(ro ? changes.filter((c) => c.type === 'select') : changes, eds)), [ro]);
  const onConnect = useCallback(
    (c: Connection) => {
      if (ro) return;
      setEdges((eds) => {
        const kept = eds.filter((e) => !(e.source === c.source && (e.sourceHandle ?? null) === (c.sourceHandle ?? null)));
        return addEdge({ ...c, id: `e_${c.source}_${c.sourceHandle ?? 'next'}_${c.target}_${rid().slice(0, 4)}`, animated: true, style: EDGE_STYLE }, kept);
      });
    },
    [ro],
  );
  const isValidConnection = useCallback((c: Connection | Edge) => c.source !== c.target && nodes.find((n) => n.id === c.target)?.type !== 'start', [nodes]);

  /** Add a node below the selected one (auto-connecting its first free output) or at the viewport center / drop point. */
  const addNode = (type: FlowNodeType, at?: { x: number; y: number }) => {
    if (ro) return;
    const nid = `${type}_${rid()}`;
    const sel = !at && selectedId ? nodes.find((n) => n.id === selectedId) : undefined;
    let position = at;
    let link: Edge | null = null;
    if (!position && sel) {
      position = { x: sel.position.x, y: sel.position.y + 130 };
      const selNode = current.nodes.find((n) => n.id === sel.id);
      const used = new Set(edges.filter((e) => e.source === sel.id).map((e) => e.sourceHandle ?? (selNode ? defaultHandle(selNode) : null)));
      const free = selNode ? flowNodeHandles(selNode).find((h) => !used.has(h)) : undefined;
      if (free && type !== 'start') {
        link = { id: `e_${sel.id}_${free}_${nid}`, source: sel.id, target: nid, sourceHandle: free, animated: true, style: EDGE_STYLE };
        // Push nodes that sit right below out of the way.
        setNodes((nds) => nds.map((n) => (n.id !== sel.id && n.position.y >= position!.y - 20 && Math.abs(n.position.x - sel.position.x) < 200 ? { ...n, position: { ...n.position, y: n.position.y + 130 } } : n)));
      }
    }
    if (!position) {
      const box = wrapper.current?.getBoundingClientRect();
      const p = box ? rf.screenToFlowPosition({ x: box.left + box.width / 2, y: box.top + box.height / 3 }) : { x: 0, y: 0 };
      position = { x: Math.round(p.x - 130 + (Math.random() * 40 - 20)), y: Math.round(p.y + (Math.random() * 40 - 20)) };
    }
    setNodes((nds) => [...nds.map((n) => ({ ...n, selected: false })), { id: nid, type, position, data: defaultData(type) as Record<string, unknown>, selected: true }]);
    if (link) setEdges((eds) => [...eds, link!]);
    setSelectedId(nid);
    setSheetOpen(false);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    const type = e.dataTransfer.getData(DRAG_MIME) as FlowNodeType;
    if (!type || !(type in FLOW_NODE_META)) return;
    const p = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    addNode(type, { x: Math.round(p.x - 130), y: Math.round(p.y - 25) });
  };
  const updateData = (nid: string, data: FlowNode['data']) => setNodes((nds) => nds.map((n) => (n.id === nid ? { ...n, data: data as Record<string, unknown> } : n)));
  const deleteNode = (nid: string) => {
    setNodes((nds) => nds.filter((n) => n.id !== nid));
    setEdges((eds) => eds.filter((e) => e.source !== nid && e.target !== nid));
    setSelectedId(null);
  };
  const duplicateNode = (nid: string) => {
    const n = nodes.find((x) => x.id === nid);
    if (!n || n.type === 'start') return;
    const copyId = `${n.type}_${rid()}`;
    setNodes((nds) => [...nds.map((x) => ({ ...x, selected: false })), { ...n, id: copyId, selected: true, position: { x: n.position.x + 40, y: n.position.y + 60 }, data: structuredClone(n.data) }]);
    setSelectedId(copyId);
  };
  const focusNode = (nid: string | null) => {
    const n = nid ? nodes.find((x) => x.id === nid) : undefined;
    if (!n) return;
    setSelectedId(n.id);
    setNodes((nds) => nds.map((x) => ({ ...x, selected: x.id === n.id })));
    void rf.setCenter(n.position.x + 130, n.position.y + 30, { zoom: 1.1, duration: 400 });
  };
  const back = async () => {
    if (dirty && !(await confirm({ title: 'Leave without saving?', message: 'Your changes to this flow will be lost.', confirmLabel: 'Discard changes', tone: 'danger' }))) return;
    nav('/app/flows');
  };
  const openTest = async () => {
    if (dirty && manage) {
      if (await confirm({ title: 'Save before testing?', message: 'The test console runs the last saved version of the flow.', confirmLabel: 'Save & test' })) await save.mutateAsync().catch(() => undefined);
    }
    setSelectedId(null);
    setPanel('test');
  };
  const closePanel = () => {
    setPanel('none');
    if (params.get('test')) {
      const p = new URLSearchParams(params);
      p.delete('test');
      setParams(p, { replace: true });
    }
  };

  if (q.error) return <div className="vp-card"><ErrorState error={q.error} onRetry={q.refetch} /></div>;
  if (!agent || !original)
    return (
      <div className="space-y-4">
        <Skeleton className="h-16 w-1/2" />
        <Skeleton className="h-[520px] w-full rounded-2xl" />
      </div>
    );
  if (agent.agentType !== 'flow')
    return (
      <div className="vp-card p-8 text-center">
        <p className="text-sm text-ink-600">This agent is not a flow.</p>
        <Link to={`/app/agents/${id}`} className="mt-2 inline-block text-sm font-semibold text-brand-700 hover:underline">
          Open it in the agent editor
        </Link>
      </div>
    );

  const selected = selectedId ? current.nodes.find((n) => n.id === selectedId) : undefined;
  const hasStart = current.nodes.some((n) => n.type === 'start');
  const isActive = agent.status === 'published' && !!agent.publishedVersion;
  const palette = (hasStart ? FLOW_PALETTE : (['start', ...FLOW_PALETTE] as FlowNodeType[])).map((t) => {
    const S = NODE_STYLE[t];
    const C = FLOW_COLORS[t];
    return (
      <li key={t}>
        <div
          draggable={!ro}
          onDragStart={(e) => {
            e.dataTransfer.setData(DRAG_MIME, t);
            e.dataTransfer.effectAllowed = 'move';
          }}
          className={cn('group flex items-center gap-3 rounded-xl border border-l-4 border-ink-200 bg-white py-2.5 pl-2.5 pr-2 shadow-xs transition', C.accent, !ro && 'cursor-grab hover:shadow-sm active:cursor-grabbing')}
          title={FLOW_NODE_META[t].description}
        >
          <span className={cn('inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-white', C.tile)}>
            <S.icon size={17} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold text-ink-900">{FLOW_NODE_META[t].label}</span>
            <span className="block truncate text-xs text-ink-500">{FLOW_NODE_META[t].short}</span>
          </span>
          {!ro && (
            <button type="button" onClick={() => addNode(t)} className={cn('inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg hover:bg-ink-100', C.text)} aria-label={`Add ${FLOW_NODE_META[t].label} node`}>
              <Plus size={16} />
            </button>
          )}
        </div>
      </li>
    );
  });

  return (
    <FlowUi.Provider value={ui}>
      <div className="-mx-4 -my-6 flex h-[calc(100dvh-4rem)] min-h-[560px] overflow-hidden bg-ink-50 sm:-mx-8 sm:-my-8">
        {/* ADD NODES panel */}
        <aside className="hidden w-[264px] shrink-0 flex-col border-r border-ink-200 bg-gradient-to-b from-teal-50/70 to-white lg:flex">
          <div className="border-b border-ink-200/80 px-4 pb-4 pt-4">
            <button type="button" onClick={() => void back()} className="inline-flex items-center gap-2 text-sm font-medium text-ink-700 hover:text-ink-950">
              <ArrowLeft size={16} /> Back to Flows
            </button>
            <div className="mt-4 flex items-center gap-3">
              <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-teal-400 to-teal-600 text-white shadow-sm">
                <GitBranch size={19} />
              </span>
              <div>
                <div className="text-sm font-semibold text-ink-900">Flow Builder</div>
                <div className="text-xs text-teal-600">Visual workflow editor</div>
              </div>
            </div>
          </div>
          <div className="px-4 pb-2 pt-4 text-[11px] font-semibold uppercase tracking-[0.12em] text-teal-700">Add nodes</div>
          <ul className="vp-scroll flex-1 space-y-2 overflow-y-auto px-3 pb-4">{palette}</ul>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          {/* Header */}
          <header className="flex flex-wrap items-start gap-x-4 gap-y-3 border-b border-ink-200 bg-white px-4 py-3 sm:px-5">
            <button type="button" onClick={() => void back()} className="mt-1 rounded-lg p-1.5 text-ink-600 hover:bg-ink-100 lg:hidden" aria-label="Back to Flows">
              <ArrowLeft size={18} />
            </button>
            <div className="min-w-0 flex-1 basis-[260px]">
              <input
                value={meta.name}
                readOnly={ro}
                maxLength={80}
                onChange={(e) => setMeta({ ...meta, name: e.target.value })}
                aria-label="Flow name"
                className="w-full truncate rounded-md border border-transparent bg-transparent px-1 text-lg font-semibold text-ink-950 outline-none hover:border-ink-200 focus:border-brand-400"
              />
              <input
                value={meta.description}
                readOnly={ro}
                maxLength={500}
                placeholder="Add a description…"
                onChange={(e) => setMeta({ ...meta, description: e.target.value })}
                aria-label="Flow description"
                className="w-full truncate rounded-md border border-transparent bg-transparent px-1 text-sm text-ink-600 outline-none hover:border-ink-200 focus:border-brand-400"
              />
              <div className="mt-1 flex flex-wrap items-center gap-2 px-1">
                <Switch size="sm" checked={isActive} disabled={!manage || !!active.pendingId || dirty} onChange={(v) => active.toggle({ id, name: agent.name, active: v })} label={<span className="text-xs font-medium text-ink-700">{isActive ? 'Active' : 'Inactive'}</span>} />
                {agent.publishedVersion && <Badge tone="gray">Live v{agent.publishedVersion}</Badge>}
                {agent.hasUnpublishedChanges && agent.publishedVersion && <Badge tone="amber">Unpublished edits</Badge>}
                {dirty && <Badge tone="amber">Unsaved changes</Badge>}
                <button type="button" onClick={() => setPanel(panel === 'issues' ? 'none' : 'issues')} className="inline-flex items-center gap-1">
                  {validation.errors.length ? (
                    <Badge tone="red" icon={CircleAlert}>
                      {validation.errors.length} issue{validation.errors.length === 1 ? '' : 's'}
                    </Badge>
                  ) : (
                    <Badge tone="green">Ready to go live</Badge>
                  )}
                  {validation.warnings.length > 0 && (
                    <Badge tone="amber" icon={TriangleAlert}>
                      {validation.warnings.length}
                    </Badge>
                  )}
                </button>
                <Link to={`/app/agents/${id}`} className="text-xs font-medium text-ink-500 hover:text-brand-700 hover:underline">
                  Advanced settings
                </Link>
              </div>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-ink-600">Voice Agent (Optional)</span>
                <Select
                  className="!h-9 w-[200px]"
                  disabled={ro}
                  value={meta.voiceAgentId ?? ''}
                  onChange={(e) => setMeta({ ...meta, voiceAgentId: e.target.value || null })}
                  options={[{ value: '', label: 'No agent' }, ...(voices.data?.items ?? []).map((v) => ({ value: v.id, label: `${v.name}${v.voiceName ? ` · ${v.voiceName}` : ''}` }))]}
                  aria-label="Voice Agent (Optional)"
                />
              </label>
              <Button variant="ghost" size="sm" icon={CircleHelp} className="!h-9" onClick={() => setHelpOpen(true)}>
                Help
              </Button>
              <Button variant="outline" size="sm" icon={Play} className="!h-9 !text-teal-700" onClick={() => void openTest()}>
                Test
              </Button>
              {manage && (
                <Button size="sm" icon={Save} className="!h-9 !border-teal-700 !bg-none !bg-teal-500 !shadow-sm hover:!bg-teal-600" disabled={!dirty || meta.name.trim().length < 2} loading={save.isPending} onClick={() => save.mutate()}>
                  Save
                </Button>
              )}
            </div>
          </header>

          {/* Canvas + side panels */}
          <div className="relative min-h-0 flex-1">
            <div ref={wrapper} className="absolute inset-0" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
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
                  if (panel !== 'test') setPanel('none');
                }}
                onPaneClick={() => setSelectedId(null)}
                nodesDraggable={!ro}
                nodesConnectable={!ro}
                edgesReconnectable={false}
                deleteKeyCode={ro ? null : ['Backspace', 'Delete']}
                fitView
                fitViewOptions={{ padding: 0.2, maxZoom: 1, minZoom: 0.8 }}
                minZoom={0.2}
                maxZoom={1.75}
                proOptions={{ hideAttribution: true }}
                defaultEdgeOptions={{ animated: true, style: EDGE_STYLE }}
              >
                <Background variant={BackgroundVariant.Dots} gap={18} size={1.4} color="#cbd5e1" />
                <Controls showInteractive={false} position="bottom-left" />
                <MiniMap pannable zoomable position="bottom-right" className="!hidden !rounded-lg !border !border-ink-200 sm:!block" nodeColor={(n) => FLOW_COLORS[n.type as FlowNodeType]?.hex ?? '#8b5cf6'} nodeBorderRadius={4} maskColor="rgb(241 245 249 / 0.7)" />
              </ReactFlow>
            </div>
            {!ro && (
              <button type="button" onClick={() => setSheetOpen(true)} className="absolute bottom-4 right-4 z-10 inline-flex items-center gap-2 rounded-full bg-teal-500 px-4 py-2.5 text-sm font-semibold text-white shadow-lg hover:bg-teal-600 lg:hidden">
                <Plus size={17} /> Add node
              </button>
            )}

            {(selected || panel !== 'none') && (
              <aside className="absolute inset-y-0 right-0 z-20 flex w-full flex-col border-l border-ink-200 bg-white shadow-[var(--shadow-pop)] sm:w-[400px]">
                <div className="flex items-center justify-between border-b border-ink-100 px-4 py-3">
                  <div className="flex items-center gap-2 text-sm font-semibold text-ink-900">
                    {panel === 'test' ? (
                      <>
                        <Play size={15} className="text-teal-600" /> Test flow
                      </>
                    ) : panel === 'issues' ? (
                      <>
                        <TriangleAlert size={15} className="text-amber-600" /> Issues
                      </>
                    ) : (
                      <>
                        <Workflow size={15} className="text-brand-600" /> Node settings
                      </>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (panel !== 'none') closePanel();
                      else setSelectedId(null);
                    }}
                    className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-100 hover:text-ink-700"
                    aria-label="Close panel"
                  >
                    <X size={17} />
                  </button>
                </div>
                <div className={cn('vp-scroll min-h-0 flex-1 overflow-y-auto', panel === 'test' ? '' : 'p-4')}>
                  {panel === 'test' ? (
                    <div className="flex h-full flex-col">
                      {dirty && <p className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800">You have unsaved changes — the test runs the last saved version.</p>}
                      <TestConsole key={testKey} agentId={id} dirty={false} canCall={manage} agentType="flow" onFlowProgress={setProgress} className="min-h-[480px] flex-1 !rounded-none !border-0 !shadow-none" />
                    </div>
                  ) : panel === 'issues' ? (
                    <div className="space-y-2">
                      {validation.errors.length + validation.warnings.length === 0 && <p className="py-6 text-center text-sm text-emerald-700">No issues — this flow is ready to go live.</p>}
                      {[...validation.errors.map((e) => ({ ...e, level: 'error' as const })), ...validation.warnings.map((w) => ({ ...w, level: 'warning' as const }))].map((i, k) => (
                        <button
                          key={k}
                          type="button"
                          onClick={() => {
                            setPanel('none');
                            focusNode(i.nodeId);
                          }}
                          className={cn('flex w-full items-start gap-2 rounded-xl border px-3 py-2 text-left text-xs', i.level === 'error' ? 'border-red-200 bg-red-50 text-red-800' : 'border-amber-200 bg-amber-50 text-amber-800')}
                        >
                          {i.level === 'error' ? <CircleAlert size={14} className="mt-0.5 shrink-0" /> : <TriangleAlert size={14} className="mt-0.5 shrink-0" />}
                          <span className="min-w-0">{i.message}</span>
                        </button>
                      ))}
                    </div>
                  ) : selected ? (
                    <FlowInspector
                      key={selected.id}
                      node={selected}
                      issues={validation.errors.filter((e) => e.nodeId === selected.id)}
                      variables={varNames}
                      forms={formsQ.data?.items.filter((f) => f.isActive !== false)}
                      formsError={formsQ.isError}
                      flowId={id}
                      ro={ro}
                      onChange={(data) => updateData(selected.id, data)}
                      onDelete={() => deleteNode(selected.id)}
                      onDuplicate={() => duplicateNode(selected.id)}
                      onRemoveHandle={(h) => setEdges((eds) => eds.filter((e) => !(e.source === selected.id && e.sourceHandle === h)))}
                    />
                  ) : null}
                </div>
              </aside>
            )}
          </div>
        </div>
      </div>

      {/* Phone width: the palette becomes a sheet. */}
      <Modal open={sheetOpen} onClose={() => setSheetOpen(false)} title="Add nodes" description="Tap + to add a node below the selected one.">
        <ul className="space-y-2">{palette}</ul>
      </Modal>

      <Modal open={helpOpen} onClose={() => setHelpOpen(false)} icon={Info} title="How flows work" size="lg" footer={<Button onClick={() => setHelpOpen(false)}>Got it</Button>}>
        <div className="space-y-4 text-sm text-ink-700">
          <p>A flow runs top to bottom, one node at a time. Questions wait for the caller; everything else runs immediately and follows its output.</p>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>
              <b>Add</b> nodes with <b>+</b> (added below the selected node and connected automatically) or drag them onto the canvas.
            </li>
            <li>
              <b>Connect</b> by dragging from a node’s bottom dot to the top dot of the next node. Each output holds one connection.
            </li>
            <li>
              <b>Outputs</b>: conditions have one per branch plus <i>Else</i>; Appointment has <i>Booked</i> and <i>Failed</i>; API requests and waiting Webhooks add <i>Error</i>; Forms continue on <i>Submitted</i>.
            </li>
            <li>
              <b>Variables</b>: a Question saves the answer (e.g. <code>{'{{full_name}}'}</code>); use them in any text, email or webhook. Built-in: <code>{'{{first_name}}'}</code>, <code>{'{{company}}'}</code>, <code>{'{{agent_name}}'}</code>; bookings set <code>{'{{appointment_time}}'}</code> and <code>{'{{booking_status}}'}</code>.
            </li>
            <li>
              <b>Voice Agent</b>: pick one of your agents to borrow its voice, languages, knowledge and booking rules; “No agent” uses this flow’s own settings (Advanced settings).
            </li>
            <li>
              <b>Active</b> switches the flow on: it is published as a new version (blocking issues must be fixed first) and starts taking calls, chats and campaigns. Inactive flows take none.
            </li>
            <li>
              <b>Test</b> talks to the last saved version: tools and emails are simulated, the current node is highlighted and every run appears under Execution Logs.
            </li>
          </ul>
          <p className="rounded-xl bg-ink-50 p-3 text-xs text-ink-600">Flows always run on the standard voice pipeline (node by node). Delays play as silence and audio files through the carrier on Twilio and Plivo calls.</p>
        </div>
      </Modal>
      {active.modal}
    </FlowUi.Provider>
  );
}
