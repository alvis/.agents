/** what a printed page leaves out. */
export const PRINT_CSS = `
/* a bar pinned to the foot of the window prints on every sheet, over whatever
   text falls there, and paper has nothing to press */
@media print{
  .drawer{display:none}
  body,body[data-layout="index"]{padding-bottom:0}
}
/* 60rem: on a sheet this narrow the index is a bar too, and left open its panel
   would cover every sheet */
@media print and (max-width:60rem){.spine{display:none}}
`.trim();
