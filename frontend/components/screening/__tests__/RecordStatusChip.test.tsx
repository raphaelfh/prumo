import {render, screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';

import {RecordStatusChip} from '../RecordStatusChip';

describe('RecordStatusChip', () => {
  it('labels not_retrieved "Not retrieved"', () => {
    render(<RecordStatusChip status="not_retrieved" />);
    expect(screen.getByText('Not retrieved')).toBeInTheDocument();
  });

  it('labels a held copy "Possible duplicate" in place of its status', () => {
    render(<RecordStatusChip status="to_screen" held />);
    expect(screen.getByText('Possible duplicate')).toBeInTheDocument();
    expect(screen.queryByText('To screen')).toBeNull();
  });

  it('labels a record selected elsewhere in place of To screen', () => {
    render(<RecordStatusChip status="to_screen" selectedElsewhere />);
    expect(screen.getByText('Selected elsewhere')).toBeInTheDocument();
    expect(screen.queryByText('To screen')).toBeNull();
  });

  it('a viewer reads Selected elsewhere, not In review', () => {
    render(<RecordStatusChip status="in_review" selectedElsewhere />);
    expect(screen.getByText('Selected elsewhere')).toBeInTheDocument();
    expect(screen.queryByText('In review')).toBeNull();
  });

  it('an outcome the pair settled reads Agreed', () => {
    render(<RecordStatusChip status="included" arbitrated />);
    expect(screen.getByText('Agreed')).toBeInTheDocument();
    expect(screen.queryByText('Arbitrated')).toBeNull();
  });

  it('names the possible duplicate when a record is both, which somebody must settle', () => {
    render(<RecordStatusChip status="to_screen" held selectedElsewhere />);
    expect(screen.getByText('Possible duplicate')).toBeInTheDocument();
    expect(screen.queryByText('Selected elsewhere')).toBeNull();
  });

  it('keeps the status of a record that is not To screen', () => {
    render(<RecordStatusChip status="waiting" selectedElsewhere />);
    expect(screen.getByText('Waiting for others')).toBeInTheDocument();
  });
});
