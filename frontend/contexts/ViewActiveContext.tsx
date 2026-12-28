/**
 * Whether the view a component is in is the one on screen. A page that keeps a view mounted but hidden
 * says so here, and nothing of that view then reaches past it: no dialog or menu, no shortcut, nothing
 * in the header. Outside such a page everything is on.
 */
import {createContext, useContext} from 'react';

const ViewActiveContext = createContext(true);

export const ViewActive = ViewActiveContext.Provider;

export const useViewActive = (): boolean => useContext(ViewActiveContext);
