import { Command, Option } from 'commander';

const program = new Command();
program.name('greet').addHelpCommand('help [command]', 'show help for a command');

const loud = new Option('--loud', 'shout the greeting');
console.log(loud.fullDescription());

program.addOption(loud);
program.parse(process.argv);
