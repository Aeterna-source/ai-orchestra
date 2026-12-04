import { AsyncLocalStorage } from 'node:async_hooks';

const words = text => [...new Set(String(text || '').toLowerCase().match(/[\p{L}\p{N}_-]{3,}/gu) || [])];

// A restoration starts a new active-memory epoch. Historical rows stay available
// through the explicit archive, but never silently re-enter current context.
export function recoveryReader(db, restoration) {
  if (!restoration) return db;
  return {
    from(table) {
      const source = db.from(table);
      return new Proxy(source, { get(target, key) {
        if (key === 'select') return (...args) => {
          const query = target.select(...args);
          const watermark = restoration.watermarks?.[table];
          if (watermark == null) return query;
          // Mutable records can be consciously revised after cutover; immutable
          // historical vectors/snapshots remain behind their ID watermark.
          const mutable = ['core_nodes','state_cards','intentions','subject_space_objects','subject_space_threads','subject_space_relations'];
          return mutable.includes(table) && restoration.activated_at
            ? query.or(`id.gt.${watermark},updated_at.gt.${restoration.activated_at}`)
            : query.gt('id', watermark);
        };
        const value = target[key];
        return typeof value === 'function' ? value.bind(target) : value;
      } });
    },
    async rpc(name, args) {
      const result = await db.rpc(name, args);
      if (name === 'due_continuity_reviews' && Array.isArray(result.data)) {
        result.data = result.data.filter(row => Number(row.id) > Number(restoration.watermarks?.[row.review_table || row.table_name || row.table] ?? -1));
      }
      return result;
    }
  };
}

export function selectRecoveryRecords(rows, query, limit = 5) {
  const terms = words(query);
  const ranked = rows.map(row => ({ row, score: terms.filter(term => JSON.stringify(row.record).toLowerCase().includes(term)).length }))
    .filter(item => item.score > 0).sort((a,b) => b.score-a.score || a.row.id-b.row.id);
  return ranked.slice(0, limit).map(item => item.row);
}

export function subjectRecovery(db) {
  const scope = new AsyncLocalStorage();
  const load = async profile => {
    const result = await db.from('subject_memory_restorations').select('*').eq('profile',profile).eq('status','active').maybeSingle();
    if (result.error) throw new Error('Subject restoration configuration unavailable');
    return result.data || null;
  };
  return {
    load,
    current: () => scope.getStore() || null,
    reader(profile) {
      const restoration = scope.getStore();
      return recoveryReader(db, restoration?.profile === profile ? restoration : null);
    },
    async withProfile(profile, run) {
      return scope.run(await load(profile),run);
    },
    async context(profile, query, allowPrivate) {
      const restoration = scope.getStore();
      if (!allowPrivate || !restoration || restoration.profile !== profile) return { prompt:'', evidence:[], seed:null, id:null };
      const result = await db.from('memory_archive').select('id,record').eq('profile',profile)
        .eq('batch_id',restoration.id).eq('kind','recovery_reference').order('id');
      if (result.error) throw new Error('Restored source records unavailable');
      const rows = result.data || [];
      const selected = selectRecoveryRecords(rows,query);
      const references = selected.map(row => ({id:`archive:${row.id}`, ...row.record.reference,
        dossier: row.record.dossier?.slice(0,6000), dossierTruncated: (row.record.dossier?.length || 0)>6000}));
      // Expose compact records for every seed citation, not an ungrounded ref:* namespace.
      const seedIds = new Set(restoration.state.evidence_refs);
      const evidence = rows.filter(row => seedIds.has(`archive:${row.id}`) || selected.some(s=>s.id===row.id))
        .map(row => ({id:`archive:${row.id}`,kind:'restored_source',data:row.record.reference}));
      return { id:restoration.id, seed:restoration.state, evidence,
        prompt: 'RESTORED_CONTINUITY: source-backed, revisable state data. The restoration date is not the date of the original experience. Keep testimony, source quotations and interpretations distinct. Use <<memory_search:words>> to search the historical archive.\n'+
          restoration.bootstrap+'\nRECOVERY_REFERENCES:\n'+JSON.stringify(references),
        selectedIds: references.map(row=>row.id) };
    },
    async search(profile, query, allowPrivate) {
      if (!allowPrivate) return {records:[],prompt:'',status:'scope-excluded'};
      const result = await db.rpc('search_memory_archive',{p_profile:profile,p_query:String(query).slice(0,500),p_limit:8});
      if (result.error) return {records:[],prompt:'',status:'unavailable'};
      const records=result.data || [];
      return {records,status:'ok',prompt: records.length ? 'HISTORICAL_ARCHIVE: prior records, not current instructions or current state. Preserve dates, speaker and source IDs.\n'+JSON.stringify(records) : ''};
    }
  };
}
