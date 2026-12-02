import chalk, { Level, type Options } from 'chalk';

const options: Options = { level: 2 };
const custom = new chalk.Instance(options);
const level: Level = custom.level;

console.log(custom.green(`colour level ${level}`));
console.log(chalk.bold.red('failed'));
