// The mappings of one process image as the fault classifier wants them: {start, end, prot}, sorted.
import {accessInputsFromSpace} from '../services/mm/guest-access-table.mjs';
export function guestRowsV1(space, image) { const {ranges, extent} = accessInputsFromSpace(space, image); return ranges.map(row => ({...row, end: Math.min(row.end, extent)})); }
