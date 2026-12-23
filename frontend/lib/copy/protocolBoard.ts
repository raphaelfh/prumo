/**
 * UI copy for the criteria board, the second view of Protocol. English only.
 */
export const protocolBoard = {
    viewDocument: 'Document',
    viewBoard: 'Criteria board',
    viewsLabel: 'Research question views',

    boardLabel: 'Criteria by element',
    notDescribed: 'Not described yet',
    add: 'Add',
    moveTo: 'Move to…',
    moveMenuInclude: 'Move to, still under Include',
    moveMenuExclude: 'Move to, still under Exclude',
    moved: 'Moved “{{text}}” to {{label}}',
    inTwo: '“{{text}}” is now in {{labels}}.',
    movedBack: 'Moved “{{text}}” back to {{label}}',
    undo: 'Undo',
    alreadyThere: '“{{text}}” is already in {{label}}. Nothing was moved.',
    putBack: '“{{text}}” was put back in {{label}}: no other {{side}} list stores it now.',
    gone: '“{{text}}” is no longer in {{label}}. Nothing was moved.',
} as const;
