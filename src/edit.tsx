/*
 * SPDX-License-Identifier: LGPL-2.1-or-later
 *
 * Copyright (C) 2026 Red Hat, Inc.
 */

import cockpit from 'cockpit';
import React, { useState } from 'react';
import { SimpleSelect } from 'cockpit-components-simple-select';
import { Switch } from '@patternfly/react-core/dist/esm/components/Switch';
import { HelperText, HelperTextItem } from '@patternfly/react-core/dist/esm/components/HelperText';
import { Split, SplitItem } from '@patternfly/react-core/dist/esm/layouts/Split';
import { Button } from '@patternfly/react-core/dist/esm/components/Button';
import { RhUiEditIcon } from '@patternfly/react-icons';
import { Modal, ModalBody, ModalHeader, ModalFooter } from '@patternfly/react-core/dist/esm/components/Modal';
import { TextArea } from '@patternfly/react-core/dist/esm/components/TextArea';
import { Content, ContentVariants } from '@patternfly/react-core/dist/esm/components/Content';
import { Alert } from "@patternfly/react-core/dist/esm/components/Alert/index.js";
import * as python from "python";

import { useDialogs } from "dialogs";

import {
    JSON_parse_type,
    DebouncedTextInput, DebouncedFileChooserInput,
    useDebouncer,
    Description,
    shortenstart,
    short_role_name,
} from "./utils";
import { AppConfig, RoleConfig, VarConfig, update_variable } from "./config";
import { SystemRole, SystemRoles, Option } from "./roles";

import validate_yaml_py from "./validate-yaml.py";

const _ = cockpit.gettext;

/* EDITING VARIABLES

   (The UI calls them "parameters".)

   We use different UIs for different types of variables.  A dropdown
   for strings with a limited set of choices and an on/off switch for
   booleans, for example.  If we don't have a specific UI for a type,
   we let the user edit the YAML representation in a dialog.  This
   dialog is the designated UI for type "raw", but it gets used also
   for "list" and "dict", etc.

   If we know the default value for a variable (see below), the UI
   will make it look as if the variable always has a value, even if it
   is actually omitted from the playbook.  If the variable is omitted,
   we show it with its default value instead, and let the user edit
   that.  Thus, we trust that using the default value for a variable
   is exactly the same as omitting it from the playbook. If that is
   not true, it's a bug in the role.

   Once the user has made the first edit, the variable will no longer
   be omitted from the playbook.  (There should be a explicit "Reset
   to default" action, but there isn't yet.)

   If we don't know the default value, we have to let the user
   explicitly specify whether or not the variable should be in the
   playbook.  This is done with an additional, ugly, checkbox.

   When the user edits raw YAML in a dialog, we only accept valid YAML
   before saving anything.  This means we can always construct a valid
   playbook.  But the empty string is valid YAML and means "null".
   Which in turn _probably_ causes the role to use its default.  This
   is a bit tricky, but we accept this complexity.
 */

/* A bit about how values travel through Ansible, especially "null"

   The value for a variable

   - is specified in a playbook (or not)
   - then it passes through argument validation without being changed,
   - then it might get a default value from defaults/*.yml,
   - and then it is used in some way by the role tasks.

   Generally, there is a difference between not specifying a variable
   and giving it the value "null", but it is complicated in practice.

   The argument validation step will not run for variables that have
   not been specified.  When a variable has value "null", this step
   runs and rejects that value for types like "bool" and "int", but
   allows it for type "str", since anything can be converted to a
   string.  This conversion is only done for checking, however. The
   next steps will still see "null".

   The default values in defaults/*.yml are used only when a variable
   is explicitly unspecified.  If it has been explicitly set to "null"
   in the playbook, any default for it in defaults/*.yml will be
   ignored, and it will arrive as "null" at the task.

   Note that defaults/*.yml can specify a default value that would not
   pass argument validation, and that will not be caught since
   argument validation runs before default substitution. We don't need
   to worry about that, and maybe some roles even use that as a
   feature.

   How a task reacts to unset vs "null" variables is probably up to
   the task.  When a unset variable is used during {{ }}
   interpolation, that's an error.

   When you use a variable of type "str" with a "| string" conversion
   in an interpolation and then give it the value "null" in the
   playbook, it will pass validation and be substituted as the string
   "None" in the interpolation template. It might be unexpected to see
   the Python rendering of "null" in your output, but it all makes
   sense according to the behavior described above.

   Many system roles have variables of type "str" and a default of
   "null".  The default is both declared in argument_specs, and in
   defaults/main.yml.  The value "null" as a default means "no default
   value" in practice since it is not a string.  Maybe the empty
   string has the same effect as "null", or maybe not.

   The following function encodes this to implement the predicate "do
   we know the default value".
 */

function has_default(spec: Option) {
    // "default: null" means "no default" for type "str" and is likely
    // an error for any other type except "raw".
    return spec.default !== undefined && (spec.type === "raw" || spec.default !== null);
}

const EditDirect = ({
    disabled,
    value,
    update,
} : {
    disabled: boolean,
    value: string,
    update: (val: string) => Promise<void>,
}) => {
    return (
        <DebouncedTextInput
            value={value}
            onChange={update}
            disabled={disabled}
        />
    );
};

interface YAMLMessage {
    message: string;
    line: number;
    column: number;
}

interface YAMLError {
    context?: YAMLMessage;
    problem?: YAMLMessage;
}

const YAMLMessageDetails = ({ msg } : { msg: YAMLMessage | undefined }) => {
    if (!msg || !msg.message)
        return null;

    let text;
    if (msg.line >= 0)
        text = `${msg.message} ${cockpit.format(_("(line $0, column $1)"), msg.line + 1, msg.column + 1)}`;
    else
        text = msg.message;

    return <div>{text}</div>;
};

const EditRawDialog = ({
    name,
    description,
    value,
    update,
} : {
    name: string,
    description: string | string[] | undefined,
    value: string,
    update: (val: string) => Promise<void>,
}) => {
    const Dialogs = useDialogs();
    const [localValue, setLocalValue] = useState<string>(value);
    const [error, setError] = useState<React.ReactNode>(null);

    return (
        <Modal
            id="edit-raw-modal"
            isOpen
            variant="large"
            position="top"
            onClose={Dialogs.close}
        >
            <ModalHeader
                title={cockpit.format(_("Edit $0"), name)}
            />
            <ModalBody>
                {
                    error &&
                        <>
                            <Alert
                                ouiaId="dialog-error-message"
                                variant='danger'
                                isInline
                                title={_("Invalid YAML")}
                            >
                                {error}
                            </Alert>
                            <br />
                        </>
                }
                <Description>
                    {description}
                </Description>
                <br />
                <Content component={ContentVariants.p}>
                    {_("Write YAML here. Strings are subject to Jinja2 expansion.")}
                </Content>
                <TextArea
                    className="ct-monospace-textarea ct-big-textarea"
                    value={localValue}
                    resizeOrientation="vertical"
                    onChange={
                        (_event, value) => {
                            setError("");
                            setLocalValue(value);
                        }
                    }
                />

            </ModalBody>
            <ModalFooter>
                <Button
                    onClick={
                        async () => {
                            const err = await python.spawn(validate_yaml_py, [], { }).input(localValue);
                            if (err) {
                                const data = JSON.parse(err) as YAMLError;
                                setError(
                                    <>
                                        <YAMLMessageDetails msg={data.context} />
                                        <YAMLMessageDetails msg={data.problem} />
                                    </>
                                );
                                return;
                            }
                            update(localValue);
                            Dialogs.close();
                        }
                    }
                >
                    {_("Save")}
                </Button>
                <Button
                    onClick={Dialogs.close}
                    variant="link"
                >
                    {_("Cancel")}
                </Button>
            </ModalFooter>
        </Modal>
    );
};

const EditRaw = ({
    name,
    description,
    value,
    update,
    disabled,
} : {
    name: string,
    description: string | string[] | undefined,
    value: string,
    update: (val: string) => Promise<void>,
    disabled: boolean,
}) => {
    const Dialogs = useDialogs();

    return (
        <Split className={disabled ? "ct-raw-value-disabled" : "ct-raw-value"}>
            <SplitItem isFilled>
                <Content component={ContentVariants.pre}>
                    {value}
                </Content>
            </SplitItem>
            <SplitItem>
                <Button
                    variant="plain"
                    icon={<RhUiEditIcon />}
                    isAriaDisabled={disabled}
                    onClick={
                        () => Dialogs.show(
                            <EditRawDialog
                                name={name}
                                description={description}
                                value={value}
                                update={update}
                            />
                        )
                    }
                />
            </SplitItem>
        </Split>
    );
};

const EditStr = ({
    value,
    update,
    disabled,
} : {
    value: string,
    update: (val: string) => Promise<void>,
    disabled: boolean,
}) => {
    return (
        <DebouncedTextInput
            value={JSON_parse_type(value, "")}
            onChange={val => update(JSON.stringify(val))}
            disabled={disabled}
        />
    );
};

const EditChoices = ({
    value,
    update,
    choices,
    disabled,
} : {
    value: string,
    update: (val: string) => Promise<void>,
    choices: string[],
    disabled: boolean,
}) => {
    // XXX - we use a debouncer to make the "Run" button wait for our update promise to settle...
    const debouncer = useDebouncer();

    return (
        <SimpleSelect<string>
            toggleProps={{ className: "ct-full-width" }}
            isDisabled={disabled}
            selected={JSON_parse_type(value, choices[0])}
            options={choices.map(c => ({ value: c, content: c || _("<empty string>") }))}
            onSelect={
                val => {
                    debouncer.trigger(0, () => update(JSON.stringify(val)));
                }
            }
        />
    );
};

const EditBool = ({
    value,
    update,
    disabled,
} : {
    value: string,
    update: (val: string) => Promise<void>,
    disabled: boolean,
}) => {
    // XXX - we use a debouncer to make the "Run" button wait for our update promise to settle...
    const debouncer = useDebouncer();

    const v = JSON_parse_type(value, false);
    return (
        <Switch
            isDisabled={disabled}
            isChecked={v}
            label={v ? _("True") : _("False")}
            onChange={
                (_event, val) => {
                    debouncer.trigger(0, () => update(JSON.stringify(val)));
                }
            }
        />
    );
};

const EditPath = ({
    value,
    update,
    disabled,
} : {
    value: string,
    update: (val: string) => Promise<void>,
    disabled: boolean,
}) => {
    return (
        <DebouncedFileChooserInput
            disabled={disabled}
            value={JSON_parse_type(value, "")}
            onChange={val => update(JSON.stringify(val))}
            fileChooserProps={
                {
                    title: _("Select something"),
                    allowDirectories: true,
                }
            }
        />
    );
};

export const EditVariable = ({
    config,
    validation,
    role,
    name,
    spec,
} : {
    config: AppConfig,
    validation: string | undefined,
    role: RoleConfig,
    name: string,
    spec: Option,
}) => {
    const conf_v: VarConfig = role.vars[name] || { };

    const stored_value = conf_v.value;
    const type = spec.type || "str";

    let displayed_value: string;
    if (stored_value === undefined) {
        // We always come up with a value to display.  For variables
        // with a default, it's the default.  Variables without a
        // default and without a value need to be explicitly enabled,
        // but we want to show the editing widget for them at all
        // times.  So we use something that is a reasonable starting
        // point for editing.

        if (has_default(spec)) {
            // For types with a specific editing widget, we need the
            // default as JSON since those widgets parse it as JSON.
            // For types that use EditRaw, we want it as YAML, since
            // giving the default to the user as JSON would be weird.

            const json_types = ["str", "int", "float", "bool", "path"];

            if (json_types.includes(type))
                displayed_value = JSON.stringify(spec.default);
            else
                displayed_value = spec.default_yaml || "";
        } else {
            if (type === "str" && spec.choices)
                displayed_value = JSON.stringify(spec.choices[0]);
            else if (type === "str")
                displayed_value = '""';
            else if (type === "bool")
                displayed_value = "false";
            else if (type === "path")
                displayed_value = '""';
            else
                displayed_value = "";
        }
    } else
        displayed_value = stored_value;

    const need_checkbox = !has_default(spec);
    const disabled = need_checkbox && (stored_value === undefined || !!conf_v.disabled);

    async function update(val: string) {
        await update_variable(config, role.name, name, { ...conf_v, value: val });
    }

    let comp;
    if (type === "str" && spec.choices)
        comp = <EditChoices disabled={disabled} value={displayed_value} update={update} choices={spec.choices} />;
    else if (type === "str")
        comp = <EditStr disabled={disabled} value={displayed_value} update={update} />;
    else if (type === "bool")
        comp = <EditBool disabled={disabled} value={displayed_value} update={update} />;
    else if (type === "path")
        comp = <EditPath disabled={disabled} value={displayed_value} update={update} />;
    else if (type === "int") {
        comp = (
            <EditDirect
                disabled={disabled}
                value={displayed_value}
                update={update}
            />
        );
    } else if (type === "float") {
        comp = (
            <EditDirect
                disabled={disabled}
                value={displayed_value}
                update={update}
            />
        );
    } else {
        comp = (
            <EditRaw
                disabled={disabled}
                name={shortenstart(short_role_name(role.name) + "_", name)}
                description={spec.description}
                value={displayed_value}
                update={
                    async (val: string) => {
                        await update_variable(config, role.name, name, { ...conf_v, value: val, do_jinja2: true });
                    }
                }
            />
        );
    }

    let helper_text;
    if (validation)
        helper_text = (
            <HelperText>
                <HelperTextItem variant="error">{validation}</HelperTextItem>
            </HelperText>
        );

    if (need_checkbox) {
        comp = (
            <Split hasGutter>
                <SplitItem isFilled>
                    {comp}
                </SplitItem>
                <SplitItem>
                    <Switch
                        id={role.name + "/" + name}
                        aria-label={_("Provide a value for variable $0", name)}
                        isChecked={!disabled}
                        onChange={
                            async (_event, checked) => {
                                if (checked) {
                                    const new_conf_v = { ...conf_v };
                                    delete new_conf_v.disabled;
                                    await update_variable(config, role.name, name, { ...new_conf_v, value: displayed_value });
                                } else {
                                    await update_variable(config, role.name, name, { ...conf_v, disabled: true });
                                }
                            }
                        }
                    />
                </SplitItem>
            </Split>
        );
    }

    return (
        <>
            {comp}
            {helper_text}
        </>
    );
};

function validate_variable(conf_v: VarConfig | undefined, spec: Option) {
    // A required variable must have a value.  Variables that are both
    // required and have a default don't make sense, and we resolve
    // this by ignoring the "required" flag in that case.

    if (spec.required && !has_default(spec)) {
        if (!conf_v || conf_v.disabled || conf_v.value === undefined)
            return _("Parameter is required");
    }

    // We only need to validate variables that are edited via the
    // EditDirect component.  The rest are guaranteed to be valid by
    // construction.

    // Numbers are surprisingly tricky. JSON and YAML and the PyYAML
    // implementation used by Ansible don't seem to agree on their
    // syntax.  For example, "1e2" is a number in JSON (and the
    // "Number" constructor) but not for PyYAML.
    //
    // If "1e2" is used as a port with the nbde_server role, for
    // example, it passes the argument validation done by
    // argument_specs.yml and any other checks performed by the role
    // tasks. However, it will end up verbatim as "ListenStream=2e3"
    // in the systemd override file, which is invalid and systemd wont
    // even load it.  Also, the selinux part of the role will fail
    // with
    //
    //    ValueError: invalid literal for int() with base 10: '2e3'
    //
    // So we are super conservative here and don't allow scientific
    // notation or octal prefixes or anything beyond third grade math.

    if (!conf_v || conf_v.disabled || conf_v.value === undefined)
        return;

    const value = conf_v.value;

    if (spec.type === "int") {
        if (!value.trim().match(/^-?(0|[1-9][0-9]*)$/))
            return _("Must be an integer");
    } else if (spec.type === "float") {
        if (!value.trim().match(/^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/))
            return _("Must be a number");
    }
}

export interface RoleValidation {
    // Disabled roles are never invalid but might still have
    // var_errors.
    invalid: boolean;
    var_errors: Record<string, string | undefined>;
}

function validate_role(role: RoleConfig, system_role: SystemRole): RoleValidation {
    const result: RoleValidation = {
        invalid: false,
        var_errors: { },
    };

    for (const [name, spec] of Object.entries(system_role.arguments?.argument_specs?.main?.options || {})) {
        const err = validate_variable(role.vars[name], spec);
        if (err) {
            if (role.enabled)
                result.invalid = true;
            result.var_errors[name] = err;
        }
    }

    return result;
}

export interface Validation {
    invalid: boolean;
    role_errors: Record<string, RoleValidation>;
}

export function validate_all(config: AppConfig, system_roles: SystemRoles): Validation {
    const result: Validation = {
        invalid: false,
        role_errors: { },
    };

    for (const role of config.config.roles) {
        const system_role = system_roles[role.name];
        if (system_role) {
            const err = validate_role(role, system_role);
            result.role_errors[role.name] = err;
            if (err.invalid)
                result.invalid = true;
        }
    }

    return result;
}
