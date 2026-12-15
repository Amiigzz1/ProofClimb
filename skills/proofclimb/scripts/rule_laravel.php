<?php
declare(strict_types=1);

namespace ProofClimb;

use Illuminate\Validation\ValidationRuleParser;
use Illuminate\Validation\Validator;

/**
 * Inspect native rules already expanded by a trusted Laravel test harness.
 * Register one reviewed validator per source, class and action. No dispatch,
 * reads of request values, database queries, or dynamic project loading here.
 */
function observeFields(array $items, array $bindings): array
{
    $observations = [];
    foreach ($items as $item) {
        if ($item['layer'] !== 'request') {
            continue;
        }
        $validator = $bindings[$item['file']][$item['owner']][$item['action']] ?? null;
        if (!$validator instanceof Validator) {
            continue;
        }
        $rules = $validator->getRules()[$item['field']] ?? [];
        if (!$rules) {
            continue;
        }
        $seen = [];
        $conditional = false;
        foreach ($rules as $raw) {
            if (!is_string($raw)) {
                $conditional = true;
                continue;
            }
            [$name, $args] = ValidationRuleParser::parse($raw);
            if (!is_string($name)) {
                continue;
            }
            if (preg_match('/^(Exclude|Prohibited|Sometimes|RequiredIf|RequiredUnless|RequiredWith)/', $name)) {
                $conditional = true;
            }
            $seen[$name][] = $args;
        }
        $answer = [];
        if (!$conditional) {
            $answer['required'] = isset($seen['Required']);
        }
        $answer['nullable'] = isset($seen['Nullable']);
        if (isset($seen['Unique']) && count($seen['Unique']) === 1) {
            $parts = $seen['Unique'][0];
            if (count($parts) <= 2 || (count($parts) <= 4 && ($parts[2] ?? '') === 'NULL')) {
                $answer['unique'] = true;
            }
        }
        if (isset($seen['In']) && count($seen['In']) === 1 && count($seen['In'][0]) <= 128) {
            $answer['choices'] = $seen['In'][0];
        }
        $numeric = isset($seen['Integer']) || isset($seen['Numeric']) || isset($seen['Decimal']);
        if (isset($seen['String']) !== $numeric) {
            foreach (['Min' => 0, 'Max' => 1] as $key => $offset) {
                $limits = array_column($seen[$key] ?? [], 0);
                $limits = array_merge($limits, array_column($seen['Between'] ?? [], $offset));
                if (count($limits) === 1 && is_string($limits[0]) && preg_match('/^-?\d{1,15}$/D', $limits[0])) {
                    $answer[strtolower($key) . ($numeric ? '' : '_length')] = (int) $limits[0];
                }
            }
        }
        $observations[$item['id']] = (object) $answer;
    }
    return $observations;
}
