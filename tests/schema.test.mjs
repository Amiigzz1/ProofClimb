import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, existsSync, symlinkSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { schema } from '../skills/proofclimb/scripts/schema.mjs'

const cli = fileURLToPath(new URL('../skills/proofclimb/scripts/hc.mjs', import.meta.url))
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'schema-review-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const write = (file, text) => writeFileSync(join(root, file), text)
  return { root, write }
}

test('Laravel maps only up, including inferred targets, nullable keys, index order and explicit relationships', t => {
  const { root, write } = fixture(t)
  write('create.php', `<?php
return new class extends Migration {
    public function up(): void {
        Schema::create('posts', function (Blueprint $table) {
            $table->id();
            $table->foreignId('category_id')->nullable()->constrained()->nullOnDelete();
            $table->foreignId('editor_id')->constrained('staff', 'id')->cascadeOnUpdate();
            $table->string('slug')->unique()->default('DO_NOT_LEAK');
            $table->timestamps();
            // $table->foreignId('ignore_id')->constrained();
        });
    }
    public function down() {
        Schema::create('rollback_only', function ($q) { $q->id(); });
    }
};`)
  write('update.php', `<?php
Schema::table("posts", function (Blueprint $b) {
    $b->unsignedBigInteger('publisher_id');
    $b->foreign('publisher_id')
      ->references("id")->on("publishers")->onDelete('cascade');
    $b->index(['publisher_id', 'slug']);
});`)
  const report = schema(root, ['create.php', 'update.php'])
  assert.equal(report.decision, 'mapped')
  assert.equal(report.layer, 'source')
  assert.equal(report.tables.length, 2)
  assert.equal(report.tables[0].line, 4)
  assert.equal(report.tables[0].columns[1].nullable, true)
  assert.deepEqual(report.tables[0].columns.slice(-2).map(x => x.name), ['created_at', 'updated_at'])
  assert.deepEqual(report.tables[1].indexes[0].columns, ['publisher_id', 'slug'])
  assert.deepEqual(report.externalTargets, ['categories', 'staff', 'publishers'])
  const [category, editor, publisher] = report.relations
  assert.equal(category.status, 'candidate')
  assert.equal(category.inferred, true)
  assert.equal(category.line, 6)
  assert.equal(category.onDelete, 'SET NULL')
  assert.equal(editor.onUpdate, 'CASCADE')
  assert.equal(publisher.onDelete, 'CASCADE')
  assert.equal(publisher.file, 'update.php')
  assert.equal(publisher.line, 4)
  assert.doesNotMatch(JSON.stringify(report), /DO_NOT_LEAK|rollback_only|ignore_id/)
})

test('SQL keeps ordered composite keys and inline constraints without storing defaults or statement text', t => {
  const { root, write } = fixture(t)
  write('schema.sql', `CREATE TABLE accounts (tenant_id INT, id INT, PRIMARY KEY(tenant_id, id));
CREATE TABLE IF NOT EXISTS "orders" (
    id BIGINT PRIMARY KEY,
    tenant_id INT NOT NULL,
    owner_id INT NOT NULL,
    notes VARCHAR(50) DEFAULT 'text, REFERENCES hidden(id)',
    balance DECIMAL(12,2),
    "reviewer" INT REFERENCES people(id) ON DELETE SET NULL,
    CONSTRAINT fk_owner FOREIGN KEY (tenant_id, owner_id)
        REFERENCES accounts (tenant_id, id) ON UPDATE CASCADE ON DELETE NO ACTION
);
-- CREATE TABLE fake(id INT);
CREATE UNIQUE INDEX by_owner ON orders (tenant_id, owner_id);`)
  const child = spawnSync(process.execPath, [cli, 'schema', root, 'schema.sql'], { encoding: 'utf8' })
  assert.equal(child.status, 0, child.stdout)
  const report = JSON.parse(child.stdout)
  assert.deepEqual(report.tables[0].indexes[0].columns, ['tenant_id', 'id'])
  assert.equal(report.tables[1].columns[1].nullable, false)
  assert.equal(report.tables[2].indexes[0].kind, 'unique')
  assert.equal(report.relations[0].onDelete, 'SET NULL')
  assert.deepEqual(report.relations[1].columns,
    [{ source: 'tenant_id', target: 'tenant_id' }, { source: 'owner_id', target: 'id' }])
  assert.equal(report.relations[1].onUpdate, 'CASCADE')
  assert.equal(report.relations[1].onDelete, 'NO ACTION')
  assert.deepEqual(report.externalTargets, ['people'])
  assert.doesNotMatch(child.stdout, /fake|hidden|DECIMAL|REFERENCES/)
})

test('unknown migrations and raw SQL produce review gaps, static inputs never execute', t => {
  const { root, write } = fixture(t)
  write('dynamic.php', `<?php
file_put_contents('effect.txt', 'NEVER');
Schema::create($tableName, function ($q) { $q->id(); });
Schema::table('posts', function ($q) {
  $q->foreignId($column)->constrained($name);
  $q->dropColumn('old');
  $q->string('password');
  $q->id();
});
DB::statement("CREATE TABLE PRIVATE_VALUE ()");`)
  write('alter.sql', 'ALTER TABLE posts ADD COLUMN color TEXT;')
  const result = schema(root, ['dynamic.php', 'alter.sql'])
  assert.equal(result.decision, 'pending')
  assert.deepEqual(result.unresolved.map(r => r.line), [3, 5, 6, 7, 10, 1])
  assert.equal(result.tables[0].columns[0].name, 'id')
  assert.equal(result.relations.length, 0)
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_VALUE|NEVER|password/)
  assert.ok(!existsSync(join(root, 'effect.txt')))
  assert.notEqual(result.revision, schema(root, ['alter.sql', 'dynamic.php']).revision)
})

test('missing, unsupported, linked and out-of-root files fail closed', t => {
  const { root, write } = fixture(t)
  mkdirSync(join(root, 'db'))
  write('db/a.sql', 'CREATE TABLE x(id INT);')
  symlinkSync(join(root, 'db'), join(root, 'linked'), 'junction')
  for (const file of ['../outside.sql', 'missing.php', 'db/a.js', 'linked/a.sql']) {
    assert.throws(() => schema(root, [file]))
  }
  write('bad.php', "Schema::create('bad',")
  assert.throws(() => schema(root, ['bad.php']))
})

test('named constraints and composite PHP keys remain distinct from unresolved string blocks', t => {
  const { root, write } = fixture(t)
  write('explicit.php', `Schema::table('invoices', function ($q) {
    $q->foreignId('buyer_id')->constrained(table: 'members', column: 'account_id');
    $q->foreign(['desk_id', 'ref_id'])->references(['desk', 'reference'])->on('receipts');
  });`)
  write('raw.php', '<?php $text = <<<SQL\nSchema::create("hidden_table", foo);\nSQL;')
  const result = schema(root, ['explicit.php', 'raw.php'])
  assert.equal(result.relations[0].target, 'members')
  assert.equal(result.relations[0].columns[0].target, 'account_id')
  assert.equal(result.relations[1].columns[1].target, 'reference')
  assert.equal(result.unresolved.length, 1)
  assert.doesNotMatch(JSON.stringify(result), /hidden_table/)
})
