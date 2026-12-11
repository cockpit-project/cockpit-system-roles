/*
 * SPDX-License-Identifier: LGPL-2.1-or-later
 *
 * Copyright (C) 2026 Red Hat, Inc.
 */

import cockpit from 'cockpit';
import React, { useState } from 'react';
import { Dialogs, useDialogs, WithDialogs } from "dialogs";
import { superuser } from "superuser";
import { SuperuserButton } from "superuser-dialogs";
import { useEvent } from 'hooks';

import { Page, PageSection } from '@patternfly/react-core/dist/esm/components/Page';
import { Card, CardHeader, CardTitle } from '@patternfly/react-core/dist/esm/components/Card';
import { Table, Tbody, Tr, Td } from '@patternfly/react-table';
import { Bullseye } from '@patternfly/react-core/dist/esm/layouts/Bullseye';
import { Spinner } from '@patternfly/react-core/dist/esm/components/Spinner';
import { EmptyState, EmptyStateActions, EmptyStateBody, EmptyStateFooter } from '@patternfly/react-core/dist/esm/components/EmptyState';
import { Button } from '@patternfly/react-core/dist/esm/components/Button';
import { RhUiTrashIcon, RhUiExternalLinkIcon, RhUiAddCircleIcon } from '@patternfly/react-icons';
import { Modal, ModalBody, ModalHeader, ModalFooter } from '@patternfly/react-core/dist/esm/components/Modal';
import { Switch } from '@patternfly/react-core/dist/esm/components/Switch';
import { DropdownItem } from '@patternfly/react-core/dist/esm/components/Dropdown';
import { Divider } from '@patternfly/react-core/dist/esm/components/Divider';
import { Title } from '@patternfly/react-core/dist/esm/components/Title';
import { Label, LabelStatus } from '@patternfly/react-core/dist/esm/components/Label';

import {
    shortenstart, short_role_name,
    Description,
    KebabMenu,
    TwoResizableColumns,
    DragTable, DragTableRow,
} from "./utils";
import { ToastArea } from "./toaster";
import { useAppConfig, AppConfig, RoleConfig, add_roles, remove_role, move_role, enable_role } from "./config";
import { useSystemRoles, SystemRole, SystemRoles, Option } from "./roles";
import { PlaybookExecution } from "./run";
import { EditVariable, Validation, RoleValidation, validate_all } from "./edit";
import { Split, SplitItem } from '@patternfly/react-core/dist/esm/layouts/Split';
import { Form, FormGroup, FormHelperText } from '@patternfly/react-core/dist/esm/components/Form';
import { HelperText, HelperTextItem } from '@patternfly/react-core/dist/esm/components/HelperText';

const _ = cockpit.gettext;

const AddRoleDialog = ({
    config,
    roles,
    filter,
} : {
    config: AppConfig,
    roles: SystemRoles,
    filter: (role: SystemRole) => boolean,
}) => {
    const Dialogs = useDialogs();
    const [selectedRoles, setSelectedRoles] = useState<Set<string>>(() => new Set());

    function toggleRole(name: string) {
        setSelectedRoles(sel => {
            const newSel = new Set(sel);
            if (newSel.has(name))
                newSel.delete(name);
            else
                newSel.add(name);
            return newSel;
        });
    }

    const useableRoles = Object.values(roles).filter(r => r.arguments?.argument_specs?.main?.options);
    useableRoles.sort((a, b) => a.name.localeCompare(b.name));

    const availableRoles = useableRoles.filter(filter);

    let body;
    if (availableRoles.length > 0) {
        body = (
            <Table>
                <Tbody>
                    {
                        availableRoles.map(
                            (role, index) => {
                                return (
                                    <Tr
                                        key={role.name}
                                        isClickable
                                        onRowClick={() => toggleRole(role.name)}
                                    >
                                        <Td
                                            select={
                                                {
                                                    isSelected: selectedRoles.has(role.name),
                                                    rowIndex: index
                                                }
                                            }
                                        />
                                        <Td>{role.name}</Td>
                                        <Td>{role.meta?.galaxy_info?.description}</Td>
                                    </Tr>
                                );
                            }
                        )
                    }
                </Tbody>
            </Table>
        );
    } else {
        body = (
            <EmptyState>
                <EmptyStateBody>
                    {
                        useableRoles.length === 0
                            ? _("No system roles available")
                            : _("All system roles have already been added")
                    }
                </EmptyStateBody>
            </EmptyState>
        );
    }

    return (
        <Modal
            id="add-role-modal"
            isOpen
            variant="medium"
            position="top"
            onClose={Dialogs.close}
        >
            <ModalHeader title={_("Add System Roles")} />
            <ModalBody>
                { body }
            </ModalBody>
            <ModalFooter>
                <Button
                    variant="primary"
                    isAriaDisabled={availableRoles.length === 0 || selectedRoles.size === 0}
                    onClick={
                        async () => {
                            const selectedRolesInOrder = availableRoles.filter(role => selectedRoles.has(role.name));
                            await add_roles(config, selectedRolesInOrder.map(role => role.name));
                            Dialogs.close();
                        }
                    }
                >
                    {_("Add roles")}
                </Button>
                <Button
                    variant="link"
                    onClick={Dialogs.close}
                >
                    {_("Cancel")}
                </Button>
            </ModalFooter>
        </Modal>
    );
};

const RemoveRoleDialog = ({
    config,
    name,
} : {
    config: AppConfig,
    name: string,
}) => {
    const Dialogs = useDialogs();

    return (
        <Modal
            id="remove-role-modal"
            isOpen
            variant="medium"
            position="top"
            onClose={Dialogs.close}
        >
            <ModalHeader
                title={cockpit.format(_("Permanently remove system role $0?"), short_role_name(name))}
                titleIconVariant="danger"
            />
            <ModalBody>
                {_("Removing a system role will lose all its parameter values.")}
            </ModalBody>
            <ModalFooter>
                <Button
                    variant="danger"
                    onClick={
                        () => {
                            // Error comes via a toast
                            remove_role(config, name);
                            Dialogs.close();
                        }
                    }
                >
                    {_("Remove role")}
                </Button>
                <Button
                    variant="link"
                    onClick={Dialogs.close}
                >
                    {_("Cancel")}
                </Button>
            </ModalFooter>
        </Modal>
    );
};

const VarRow = ({
    config,
    role,
    validation,
    name,
    spec,
} : {
    config: AppConfig,
    role: RoleConfig,
    validation: string | undefined,
    name: string,
    spec: Option,
}) => {
    const short_name = short_role_name(role.name);
    return (
        <FormGroup
            data-var={name}
            label={shortenstart(short_name + "_", name)}
            labelInfo={"(" + (spec.type || "str") + ")"}
        >
            <EditVariable
                config={config}
                validation={validation}
                role={role}
                name={name}
                spec={spec}
            />
            <FormHelperText>
                <HelperText>
                    <HelperTextItem>
                        <Description>
                            {spec.description}
                        </Description>
                    </HelperTextItem>
                </HelperText>
            </FormHelperText>
        </FormGroup>
    );
};

const RolePanel = ({
    config,
    validation,
    role,
    system_role,
} : {
    config: AppConfig,
    validation: RoleValidation | undefined,
    role: RoleConfig,
    system_role: SystemRole | undefined,
}) => {
    if (!system_role)
        return <EmptyState titleText={_("Role not found")} />;

    return (
        <div id="role-edit">
            <Title headingLevel="h2">
                {short_role_name(role.name)}
            </Title>
            <Description>
                {system_role.meta?.galaxy_info?.description}
            </Description>
            <br />
            <Form isHorizontal className="ct-wide-form">
                {
                    Object.entries(system_role.arguments?.argument_specs?.main?.options || {}).map(
                        ([name, spec]) => {
                            return (
                                <VarRow
                                    key={name}
                                    config={config}
                                    validation={validation?.var_errors[name]}
                                    role={role}
                                    name={name}
                                    spec={spec}
                                />
                            );
                        }
                    )
                }
            </Form>
            <br />
        </div>
    );
};

function role_doc_link(role: RoleConfig): string {
    const parts = role.name.split(".");
    if (parts.length > 1) {
        const collection = parts.slice(0, parts.length - 1).join("/");
        const name = parts[parts.length - 1];
        return `https://galaxy.ansible.com/ui/repo/published/${collection}/content/role/${name}/`;
    } else {
        return `https://galaxy.ansible.com/ui/search/?keywords=${role.name}`;
    }
}

const RoleRow = ({
    config,
    validation,
    role,
    isSelected,
    onSelect,
    Dialogs,
} : {
    config: AppConfig,
    validation: Validation,
    role: RoleConfig,
    isSelected: boolean,
    onSelect: () => void,
    Dialogs: Dialogs,
}): DragTableRow => {
    const short_name = short_role_name(role.name);

    return {
        key: role.name,
        props: {
            isSelectable: true,
            isClickable: true,
            isRowSelected: isSelected,
            ouiaId: role.name,
            "aria-label": isSelected ? `Selected system role, ${short_name}` : short_name,
        },
        columns: (
            <>
                <Td modifier="fitContent">
                    <Switch
                        isChecked={!!role.enabled}
                        onChange={
                            (_event, val) => {
                                enable_role(config, role.name, val);
                            }
                        }
                        aria-label={short_name}
                    />
                </Td>
                <Td
                    onClick={onSelect}
                >
                    <Split hasGutter>
                        <SplitItem isFilled>
                            <b>{short_name}</b>
                        </SplitItem>
                        <SplitItem>
                            {
                                validation.role_errors[role.name]?.invalid &&
                                    <Label
                                        isCompact
                                        status={LabelStatus.danger}
                                    >
                                        {_("Invalid parameter values")}
                                    </Label>
                            }
                        </SplitItem>
                    </Split>
                </Td>
                <Td modifier="fitContent" hasAction>
                    <KebabMenu
                        ariaLabel={_("Role actions")}
                    >
                        <DropdownItem
                            data-read-more
                            target="_blank"
                            rel="noopener noreferrer"
                            to={role_doc_link(role)}
                            icon={<RhUiExternalLinkIcon />}
                        >
                            {_("Read more")}
                        </DropdownItem>
                        <Divider />
                        <DropdownItem
                            data-remove
                            onClick={
                                () => {
                                    Dialogs.show(<RemoveRoleDialog config={config} name={role.name} />);
                                }
                            }
                            icon={<RhUiTrashIcon />}
                            isDanger
                        >
                            {_("Remove")}
                        </DropdownItem>
                    </KebabMenu>
                </Td>
            </>
        ),
    };
};

const ConfiguredRoles = ({
    config,
    system_roles,
    validation,
} : {
    config: AppConfig
    system_roles: SystemRoles,
    validation: Validation,
}) => {
    const Dialogs = useDialogs();
    const [selectedRole, setSelectedRole] = useState<string>(config.config.roles[0]?.name);

    function add_role() {
        const config_roles = config.config.roles.map(r => r.name);
        Dialogs.show(
            <AddRoleDialog
                config={config}
                roles={system_roles}
                filter={role => !config_roles.includes(role.name)}
            />);
    }

    const actions = (
        <Button
            id="add-role"
            icon={<RhUiAddCircleIcon />}
            onClick={add_role}
        >
            {_("Add System Roles")}
        </Button>
    );

    const roles = config.config.roles;
    let body;

    if (roles.length > 0) {
        const selectedRoleConfig = roles.find(r => r?.name === selectedRole) || roles[0];

        body = (
            <TwoResizableColumns>
                <DragTable
                    onDrop={(from, to) => move_role(config, from, to)}
                    rows={
                        config.config.roles.map(
                            role => (
                                RoleRow({
                                    Dialogs,
                                    config,
                                    role,
                                    validation,
                                    isSelected: role === selectedRoleConfig,
                                    onSelect: () => setSelectedRole(role.name)
                                })
                            )
                        )
                    }
                />
                <RolePanel
                    config={config}
                    validation={validation.role_errors[selectedRoleConfig.name]}
                    role={selectedRoleConfig}
                    system_role={system_roles[selectedRoleConfig.name]}
                />
            </TwoResizableColumns>
        );
    } else {
        body = (
            <EmptyState
                titleText={_("No system roles added")}
            >
                <EmptyStateBody>
                    {_("Add system roles to edit their parameters.  Run the playbook to apply them to your local machine.")}
                </EmptyStateBody>
            </EmptyState>
        );
    }

    return (
        <Card id="configured-roles">
            <CardHeader actions={{ actions }}>
                <CardTitle>{_("System Roles")}</CardTitle>
            </CardHeader>
            { body }
        </Card>
    );
};

const MainSection = () => {
    const { config, error: config_error } = useAppConfig();
    const { roles, error: roles_error } = useSystemRoles();

    if (config_error)
        return (
            <EmptyState>
                {cockpit.format(_("Can't load configuration: $0"), String(config_error))}
            </EmptyState>
        );

    if (roles_error)
        return (
            <EmptyState>
                {cockpit.format(_("Can't load system roles: $0"), String(roles_error))}
            </EmptyState>
        );

    if (!config || !roles)
        return (
            <Bullseye>
                <Spinner />
            </Bullseye>
        );

    const validation = validate_all(config, roles);

    return (
        <>
            <ConfiguredRoles config={config} system_roles={roles} validation={validation} />
            <PlaybookExecution config={config} system_roles={roles} validation={validation} />
        </>
    );
};

const WithSuperuser = ({
    children
} : {
    children: React.ReactNode
}) => {
    useEvent(superuser, "changed");

    if (superuser.allowed === null) {
        return (
            <Bullseye>
                <Spinner />
            </Bullseye>
        );
    }

    if (superuser.allowed === false) {
        return (
            <EmptyState titleText={_("Administrative access required")}>
                <EmptyStateFooter>
                    <EmptyStateActions>
                        <SuperuserButton />
                    </EmptyStateActions>
                </EmptyStateFooter>
            </EmptyState>
        );
    }

    return children;
};

export const Application = () => {
    return (
        <>
            <ToastArea />
            <Page className='pf-m-no-sidebar'>
                <PageSection hasBodyWrapper={false} isFilled hasOverflowScroll>
                    {/* One WithDialogs here so that
                        WithSuperuser can open a dialog
                      */}
                    <WithDialogs>
                        <WithSuperuser>
                            {/* Another WithDialogs nested here so
                                that dialogs close when switching to
                                limited access
                              */}
                            <WithDialogs>
                                <MainSection />
                            </WithDialogs>
                        </WithSuperuser>
                    </WithDialogs>
                </PageSection>
            </Page>
        </>
    );
};
