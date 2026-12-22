-- v5.6: the removal audit ignores removals the corrections were allowed to make (see-through glass, ground the
-- independent outline also calls "not vehicle"). Still proposed (shadow mode) until validated on independent photos.
UPDATE engine_rules SET introduced_in = 'v5.6',
  validation = 'v5.5 would flag 46/64 (intended corrections counted). v5.6: 0/17 false flags on tuning photos; not yet validated on independent photos'
WHERE rule = 'removalAudit';
