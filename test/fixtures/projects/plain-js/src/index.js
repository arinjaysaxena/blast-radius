const { addsRequired, dropsParam, fine, Level } = require('kit');
const kit = require('kit');

addsRequired('a');
dropsParam('a', 1);
console.log(fine('x'), Level.High, kit.gone);
